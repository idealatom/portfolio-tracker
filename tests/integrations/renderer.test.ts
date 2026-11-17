import { describe, expect, it } from 'vitest';
import { chromeRenderer, rendererFromEnv, type DevToolsSocket, type PageRenderer } from '../../src/lib/server/renderer.ts';
import { fetchDeBank } from '../../src/lib/server/sources.ts';

type Command = { id: number; method: string; params: Record<string, unknown>; sessionId?: string };

/** A Chrome that answers the DevTools commands a page read uses, and records them. */
function fakeChrome(options: { navigationError?: string; html?: string; finalUrl?: string } = {}) {
  const commands: Command[] = [];
  const connections: string[] = [];
  let closed = 0;
  const connect = (url: string): DevToolsSocket => {
    connections.push(url);
    const listeners: Record<string, ((event: { data?: unknown }) => void)[]> = {};
    const emit = (type: string, data?: unknown) => queueMicrotask(() => { for (const listener of listeners[type] ?? []) listener({ data: data === undefined ? undefined : JSON.stringify(data) }); });
    return {
      addEventListener(type, listener) { (listeners[type] ??= []).push(listener); if (type === 'open') emit('open'); },
      close() { closed++; },
      send(data) {
        const command = JSON.parse(data) as Command;
        commands.push(command);
        const results: Record<string, unknown> = {
          'Target.createBrowserContext': { browserContextId: 'context' }, 'Target.createTarget': { targetId: 'target' }, 'Target.attachToTarget': { sessionId: 'session' },
          'Browser.getVersion': { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/158.0.0.0 Safari/537.36' },
          'Page.navigate': options.navigationError ? { errorText: options.navigationError } : {},
          'Runtime.evaluate': { result: { value: JSON.stringify({ html: options.html ?? '<html><body>wallet</body></html>', url: options.finalUrl ?? command.params.url }) } }
        };
        emit('message', { id: command.id, result: results[command.method] ?? {} });
        if (command.method === 'Page.navigate' && !options.navigationError) {
          for (const event of [{ method: 'Network.requestWillBeSent', params: { requestId: 'r1' } }, { method: 'Network.loadingFinished', params: { requestId: 'r1' } }, { method: 'Page.loadEventFired', params: {} }]) emit('message', { ...event, sessionId: 'session' });
        }
      }
    };
  };
  const requests: string[] = [];
  const transport: typeof fetch = async (input) => { requests.push(String(input)); return Response.json({ webSocketDebuggerUrl: 'ws://browser:9222/devtools/browser/abc' }); };
  const renderer = chromeRenderer({ endpoint: 'http://browser:9222', settleMs: 0, connect, resolve: async () => '10.0.0.5' });
  return { renderer, transport, commands, connections, requests, closed: () => closed };
}

describe('the server\'s own Chrome', () => {
  it('reads a page in a context of its own, as a visitor\'s browser, and is not metered', async () => {
    const chrome = fakeChrome({ finalUrl: 'https://debank.com/profile/0xabc' });
    const rendered = await chrome.renderer.render('https://debank.com/profile/0xabc', { transport: chrome.transport });
    expect(rendered).toMatchObject({ html: '<html><body>wallet</body></html>', finalUrl: 'https://debank.com/profile/0xabc', browserMs: expect.any(Number) });
    // Chrome answers DevTools requests only by IP address, so the service name is resolved first.
    expect(chrome.requests).toEqual(['http://10.0.0.5:9222/json/version']);
    expect(chrome.connections).toEqual(['ws://10.0.0.5:9222/devtools/browser/abc']);
    const sent = (method: string) => chrome.commands.find(command => command.method === method)!;
    expect(sent('Target.createTarget').params).toMatchObject({ browserContextId: 'context' });
    expect(sent('Network.setUserAgentOverride').params.userAgent).toBe('Mozilla/5.0 (X11; Linux x86_64) Chrome/158.0.0.0 Safari/537.36');
    expect(sent('Page.navigate')).toMatchObject({ sessionId: 'session', params: { url: 'https://debank.com/profile/0xabc' } });
    expect(chrome.commands.at(-1)).toMatchObject({ method: 'Target.disposeBrowserContext', params: { browserContextId: 'context' } });
    expect(chrome.closed()).toBe(1);
    expect(chrome.renderer).toMatchObject({ name: 'chrome', dailyLimitSeconds: null, walletLimit: null });
  });

  it('reports a page that does not load or a browser that cannot be reached, and still cleans up', async () => {
    const failing = fakeChrome({ navigationError: 'net::ERR_NAME_NOT_RESOLVED' });
    expect(await failing.renderer.render('https://debank.com/profile/0xabc', { transport: failing.transport })).toMatchObject({ error: { kind: 'blocked', code: 'provider_unavailable' } });
    expect(failing.commands.at(-1)!.method).toBe('Target.disposeBrowserContext');
    expect(failing.closed()).toBe(1);
    const unreachable = fakeChrome();
    expect(await unreachable.renderer.render('https://debank.com/profile/0xabc', { transport: async () => { throw new TypeError('connect ECONNREFUSED'); } })).toMatchObject({ error: { kind: 'blocked', code: 'provider_unavailable' } });
    expect(unreachable.connections).toEqual([]);
  });

  it('refuses a page too large to be a wallet', async () => {
    const chrome = fakeChrome({ html: 'x'.repeat(8_000_001) });
    expect(await chrome.renderer.render('https://debank.com/profile/0xabc', { transport: chrome.transport })).toMatchObject({ error: { kind: 'invalid', code: 'provider_invalid_response' } });
  });
});

describe('DeBank through an unmetered browser', () => {
  const address = `0x${'a'.repeat(40)}`;
  const renderer = (rendered: Awaited<ReturnType<PageRenderer['render']>>): PageRenderer => ({ name: 'chrome', dailyLimitSeconds: null, walletLimit: null, render: async () => rendered });

  it('has no doubt about an allowance when a read fails without a measured time', async () => {
    const result = await fetchDeBank(address, { renderer: renderer({ error: { kind: 'timeout', code: 'provider_timeout' }, browserMs: null }) });
    expect(result).toMatchObject({ status: 'timeout', error_code: 'provider_timeout', total_usd: null, quota_uncertain: false });
  });

  it('rejects a page the browser was redirected to', async () => {
    const result = await fetchDeBank(address, { renderer: renderer({ html: '<html></html>', finalUrl: 'https://debank.com/', browserMs: 900 }) });
    expect(result).toMatchObject({ status: 'blocked', error_code: 'source_redirect', browser_ms_used: 900 });
  });
});

describe('choosing the browser from the environment', () => {
  const chrome = { BROWSER_URL: 'http://browser:9222' };
  const cloudflare = { CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32), CLOUDFLARE_BROWSER_TOKEN: 'token' };

  it('prefers the server\'s own Chrome, then Cloudflare, and syncs nothing without either', () => {
    expect(rendererFromEnv({})).toBeNull();
    expect(rendererFromEnv(chrome)).toMatchObject({ name: 'chrome', walletLimit: null, dailyLimitSeconds: null });
    expect(rendererFromEnv(cloudflare)).toMatchObject({ name: 'cloudflare', walletLimit: 10, dailyLimitSeconds: 420 });
    expect(rendererFromEnv({ ...chrome, ...cloudflare })!.name).toBe('chrome');
  });

  it('follows an explicit choice and says what a choice is missing', () => {
    expect(rendererFromEnv({ ...chrome, ...cloudflare, DEBANK_RENDERER: 'cloudflare' })!.name).toBe('cloudflare');
    expect(rendererFromEnv({ ...chrome, ...cloudflare, DEBANK_RENDERER: ' Chrome ' })!.name).toBe('chrome');
    expect(rendererFromEnv({ ...chrome, ...cloudflare, DEBANK_RENDERER: 'off' })).toBeNull();
    expect(() => rendererFromEnv({ ...cloudflare, DEBANK_RENDERER: 'chrome' })).toThrow(/BROWSER_URL/);
    expect(() => rendererFromEnv({ ...chrome, DEBANK_RENDERER: 'cloudflare' })).toThrow(/CLOUDFLARE_ACCOUNT_ID/);
    expect(() => rendererFromEnv({ DEBANK_RENDERER: 'firefox' })).toThrow(/chrome, cloudflare or off/);
  });
});
