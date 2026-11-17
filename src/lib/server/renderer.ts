import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { DEBANK_SYNC_LIMIT } from '../domain/accounts.ts';
import { readBoundedText } from './http.ts';
import { retryAfter } from './sources.ts';

/** The page as a browser shows it after its scripts ran, or why there is none. */
export type Rendered =
  | { html: string; finalUrl: string | null; browserMs: number | null }
  | { error: { kind: 'rate_limited' | 'timeout' | 'blocked' | 'invalid'; code: string }; retryAfter?: string | null; browserMs: number | null };

/**
 * Something that opens a page in a real browser. DeBank has no API for a wallet's holdings, so its page is read the
 * way a visitor's browser shows it. Which browser does that is chosen by whoever runs the server.
 */
export interface PageRenderer {
  readonly name: 'chrome' | 'cloudflare';
  /** Browser seconds a day this renderer may spend, or null when the browser is the server's own. */
  readonly dailyLimitSeconds: number | null;
  /** How many wallets may sync through it, or null for as many as wanted. */
  readonly walletLimit: number | null;
  render(url: string, options?: { transport?: typeof fetch; now?: () => Date }): Promise<Rendered>;
}

const MAX_HTML_BYTES = 8_000_000;

/**
 * Cloudflare Browser Rendering. Its free plan allows ten minutes of browser time a day; 420 seconds of them are
 * this app's, at up to 45 seconds a wallet, which is where the limit of ten syncing wallets comes from.
 */
export function cloudflareRenderer(config: { accountId: string; apiToken: string }): PageRenderer {
  return {
    name: 'cloudflare', dailyLimitSeconds: 420, walletLimit: DEBANK_SYNC_LIMIT,
    async render(url, { transport = fetch, now = () => new Date() } = {}) {
      if (!/^[\da-f]{32}$/i.test(config.accountId) || !config.apiToken.trim()) return { error: { kind: 'blocked', code: 'provider_not_configured' }, browserMs: 0 };
      let measured: number | null = null;
      try {
        const response = await transport(`https://api.cloudflare.com/client/v4/accounts/${config.accountId}/browser-rendering/content?cacheTTL=0`, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(55_000),
          headers: { authorization: `Bearer ${config.apiToken}`, 'content-type': 'application/json' },
          body: JSON.stringify({ url, gotoOptions: { waitUntil: 'networkidle2', timeout: 15_000 }, waitForTimeout: 15_000, actionTimeout: 25_000 })
        });
        const metric = response.headers.get('x-browser-ms-used');
        measured = metric !== null && /^\d+(?:\.\d+)?$/.test(metric) && Number.isFinite(Number(metric)) ? Math.ceil(Number(metric)) : null;
        if (response.status === 429) return { error: { kind: 'rate_limited', code: 'provider_rate_limited' }, retryAfter: retryAfter(response, now()), browserMs: measured };
        if (!response.ok) return { error: { kind: response.status === 408 || response.status === 504 ? 'timeout' : 'blocked', code: 'provider_unavailable' }, browserMs: measured };
        const raw = JSON.parse(await readBoundedText(response, MAX_HTML_BYTES)) as { success?: boolean; result?: unknown; meta?: { finalUrl?: unknown } };
        if (!raw || raw.success !== true || typeof raw.result !== 'string') return { error: { kind: 'invalid', code: 'provider_invalid_response' }, browserMs: measured };
        return { html: raw.result, finalUrl: typeof raw.meta?.finalUrl === 'string' ? raw.meta.finalUrl : null, browserMs: measured };
      } catch (error) {
        return { error: thrown(error), browserMs: measured };
      }
    }
  };
}

const thrown = (error: unknown): { kind: 'timeout' | 'blocked'; code: string } =>
  error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name) ? { kind: 'timeout', code: 'provider_timeout' } : { kind: 'blocked', code: 'provider_unavailable' };

/** The part of a WebSocket that the DevTools connection uses; tests supply their own. */
export interface DevToolsSocket {
  send(data: string): void;
  close(): void;
  addEventListener(type: 'open' | 'message' | 'close' | 'error', listener: (event: { data?: unknown }) => void): void;
}

interface ChromeOptions {
  /** The browser's DevTools address, for example http://browser:9222. */
  endpoint: string;
  /** How long a page may take to load and go quiet before it is read anyway. */
  navigationMs?: number;
  /** How long to keep the page open after that, for a page that refreshes its own data once it has loaded. */
  settleMs?: number;
  connect?: (url: string) => DevToolsSocket;
  resolve?: (hostname: string) => Promise<string>;
}

/**
 * A headless Chrome that runs next to the server, driven over the DevTools protocol: the `browser` service of the Compose
 * file, or any Chrome started with a remote debugging port. Nothing is metered, so no daily allowance applies and any
 * number of wallets may sync. Each page opens in a browser context of its own that is discarded afterwards.
 */
export function chromeRenderer(options: ChromeOptions): PageRenderer {
  const navigationMs = options.navigationMs ?? 15_000;
  const settleMs = options.settleMs ?? 15_000;
  const connect = options.connect ?? ((url: string) => new WebSocket(url) as unknown as DevToolsSocket);
  const resolve = options.resolve ?? (async (hostname: string) => (await lookup(hostname, { family: 4 })).address);
  return {
    name: 'chrome', dailyLimitSeconds: null, walletLimit: null,
    async render(url, { transport = fetch } = {}) {
      const started = Date.now();
      const elapsed = () => Date.now() - started;
      let socket: DevToolsSocket | null = null;
      try {
        // Chrome answers DevTools requests only when they name it by IP address or as localhost.
        const origin = new URL(options.endpoint);
        if (!isIP(origin.hostname) && origin.hostname !== 'localhost') origin.hostname = await resolve(origin.hostname);
        const version = await (await transport(`${origin.origin}/json/version`, { signal: AbortSignal.timeout(5_000), redirect: 'error' })).json() as { webSocketDebuggerUrl?: string };
        if (typeof version.webSocketDebuggerUrl !== 'string') return { error: { kind: 'blocked', code: 'provider_unavailable' }, browserMs: elapsed() };
        const address = new URL(version.webSocketDebuggerUrl);
        address.host = origin.host;
        socket = connect(address.href);
        const devtools = await openDevTools(socket);
        const page = await withTimeout(readPage(devtools, url, navigationMs, settleMs), navigationMs + settleMs + 15_000);
        if (Buffer.byteLength(page.html) > MAX_HTML_BYTES) return { error: { kind: 'invalid', code: 'provider_invalid_response' }, browserMs: elapsed() };
        return { html: page.html, finalUrl: page.url, browserMs: elapsed() };
      } catch (error) {
        return { error: thrown(error), browserMs: elapsed() };
      } finally {
        try { socket?.close(); } catch { /* The page is already read or lost. */ }
      }
    }
  };
}

type DevTools = {
  send<T = Record<string, unknown>>(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<T>;
  on(listener: (event: { method?: string; sessionId?: string; params?: Record<string, unknown> }) => void): void;
};

function openDevTools(socket: DevToolsSocket): Promise<DevTools> {
  return new Promise((resolve, reject) => {
    let nextId = 0;
    const pending = new Map<number, { resolve: (value: never) => void; reject: (error: Error) => void }>();
    const listeners: Parameters<DevTools['on']>[0][] = [];
    const fail = () => {
      const error = new Error('The browser connection closed.');
      reject(error);
      for (const call of pending.values()) call.reject(error);
      pending.clear();
    };
    socket.addEventListener('error', fail);
    socket.addEventListener('close', fail);
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data));
      const call = pending.get(message.id);
      if (!call) { for (const listener of listeners) listener(message); return; }
      pending.delete(message.id);
      if (message.error) call.reject(new Error(String(message.error.message ?? 'The browser refused a command.')));
      else call.resolve(message.result as never);
    });
    socket.addEventListener('open', () => resolve({
      send: (method, params = {}, sessionId) => new Promise((done, failed) => {
        const id = ++nextId;
        pending.set(id, { resolve: done as (value: never) => void, reject: failed });
        socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      }),
      on: (listener) => { listeners.push(listener); }
    }));
  });
}

/** Opens `url` in a fresh context, waits for it to load and go quiet, lets it settle, and returns what it shows. */
async function readPage(devtools: DevTools, url: string, navigationMs: number, settleMs: number): Promise<{ html: string; url: string }> {
  const { browserContextId } = await devtools.send<{ browserContextId: string }>('Target.createBrowserContext', { disposeOnDetach: true });
  try {
    const { targetId } = await devtools.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await devtools.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
    const inFlight = new Set<unknown>();
    let loaded = false;
    devtools.on((event) => {
      if (event.sessionId !== sessionId) return;
      if (event.method === 'Network.requestWillBeSent') inFlight.add(event.params?.requestId);
      else if (event.method === 'Network.loadingFinished' || event.method === 'Network.loadingFailed') inFlight.delete(event.params?.requestId);
      else if (event.method === 'Page.loadEventFired') loaded = true;
    });
    await devtools.send('Page.enable', {}, sessionId);
    await devtools.send('Network.enable', {}, sessionId);
    // A headless browser names itself as one, and sites that expect visitors turn it away.
    const { userAgent } = await devtools.send<{ userAgent: string }>('Browser.getVersion');
    await devtools.send('Network.setUserAgentOverride', { userAgent: userAgent.replace('HeadlessChrome', 'Chrome') }, sessionId);
    await devtools.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false }, sessionId);
    const navigation = await devtools.send<{ errorText?: string }>('Page.navigate', { url }, sessionId);
    if (navigation.errorText) throw new Error(`The page did not load: ${navigation.errorText}`);
    // Loaded with at most two requests still open for half a second: what browsers' tooling calls network idle.
    const deadline = Date.now() + navigationMs;
    for (let quietSince: number | null = null; Date.now() < deadline;) {
      if (loaded && inFlight.size <= 2) {
        quietSince ??= Date.now();
        if (Date.now() - quietSince >= 500) break;
      } else quietSince = null;
      await sleep(Math.min(100, navigationMs));
    }
    await sleep(settleMs);
    const { result } = await devtools.send<{ result: { value?: string } }>('Runtime.evaluate', { expression: 'JSON.stringify({ html: document.documentElement.outerHTML, url: location.href })', returnByValue: true }, sessionId);
    return JSON.parse(String(result.value)) as { html: string; url: string };
  } finally {
    await devtools.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
  }
}

const sleep = (milliseconds: number) => new Promise<void>(done => setTimeout(done, milliseconds));
const withTimeout = <T>(work: Promise<T>, milliseconds: number): Promise<T> => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(Object.assign(new Error('The browser took too long.'), { name: 'TimeoutError' })), milliseconds);
  work.then(resolve, reject).finally(() => clearTimeout(timer));
});

/**
 * The renderer the environment asks for. `DEBANK_RENDERER` names one (`chrome`, `cloudflare` or `off`); without it
 * the server's own Chrome is used when `BROWSER_URL` is set, then Cloudflare when its credentials are.
 */
export function rendererFromEnv(env: Record<string, string | undefined>): PageRenderer | null {
  const chrome = env.BROWSER_URL ? () => chromeRenderer({ endpoint: env.BROWSER_URL! }) : null;
  const cloudflare = env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_BROWSER_TOKEN ? () => cloudflareRenderer({ accountId: env.CLOUDFLARE_ACCOUNT_ID!, apiToken: env.CLOUDFLARE_BROWSER_TOKEN! }) : null;
  const choice = env.DEBANK_RENDERER?.trim().toLowerCase() || 'auto';
  if (choice === 'off') return null;
  if (choice === 'chrome') {
    if (!chrome) throw new Error('DEBANK_RENDERER=chrome needs BROWSER_URL, the address of a Chrome with remote debugging.');
    return chrome();
  }
  if (choice === 'cloudflare') {
    if (!cloudflare) throw new Error('DEBANK_RENDERER=cloudflare needs CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_BROWSER_TOKEN.');
    return cloudflare();
  }
  if (choice !== 'auto') throw new Error('DEBANK_RENDERER must be chrome, cloudflare or off.');
  return chrome?.() ?? cloudflare?.() ?? null;
}
