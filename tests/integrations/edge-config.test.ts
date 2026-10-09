import { afterEach, describe, expect, it, vi } from 'vitest';

const owner = '11111111-1111-4111-8111-111111111111';
const publicKey = 'sb_publishable_public_fixture';
const secretKey = 'sb_secret_server_fixture';
const legacyPublic = 'legacy-public-fixture';
const legacySecret = 'legacy-service-fixture';
const environment = { SUPABASE_URL: 'https://project.supabase.co', APP_ORIGIN: 'https://portfolio.example', CRON_SECRET: 'scheduler-fixture' };

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

async function boot(keys: Record<string, string>, expectedPublic: string, expectedSecret: string) {
  let handler: ((request: Request) => Promise<Response>) | undefined;
  let verifiedUsers = 0;
  let adminRequests = 0;
  const values: Record<string, string> = { ...environment, ...keys };
  vi.stubGlobal('Deno', { env: { get: (name: string) => values[name] }, serve: (registered: typeof handler) => { handler = registered; } });
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    if (String(input).endsWith('/auth/v1/user')) {
      if (headers.get('apikey') !== expectedPublic || headers.get('authorization') !== 'Bearer signed-user-jwt') return Response.json({}, { status: 401 });
      verifiedUsers++;
      return Response.json({ id: owner });
    }
    if (headers.get('apikey') !== expectedSecret || headers.get('authorization') !== (expectedSecret.startsWith('sb_secret_') ? null : `Bearer ${expectedSecret}`)) return Response.json({ message: 'Invalid JWT' }, { status: 401 });
    adminRequests++;
    if (String(input).endsWith('/get_profile')) return Response.json({ activated: true, isOperator: false });
    if (String(input).endsWith('/get_refresh_status')) return Response.json(null);
    return Response.json({ accounts: [], positions: [], instruments: [], quotes: [], observations: [], snapshots: [], settings: { timezone: 'UTC', observationStartedAt: null }, version: 0 });
  });
  // Import the real entrypoint; only the runtime environment and HTTP boundary are substituted.
  const entrypoint = '../../supabase/functions/portfolio-api/index.ts';
  await import(entrypoint);
  expect(handler).toBeTypeOf('function');
  const response = await handler!(new Request('https://edge.example', { method: 'POST', headers: { authorization: 'Bearer signed-user-jwt' }, body: JSON.stringify({ action: 'read' }) }));
  return { response, verifiedUsers, adminRequests, handler: handler! };
}

describe('Edge key compatibility', () => {
  it('boots with modern key dictionaries and keeps opaque API keys out of bearer authentication', async () => {
    const result = await boot({ SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: publicKey }), SUPABASE_SECRET_KEYS: JSON.stringify({ default: secretKey }) }, publicKey, secretKey);
    expect(result.response.status).toBe(200);
    expect(await result.response.json()).toMatchObject({ profile: { id: owner, active: true } });
    expect(result.verifiedUsers).toBe(1);
    expect(result.adminRequests).toBeGreaterThan(0);
  });

  it('continues to authenticate legacy-only deployments', async () => {
    const result = await boot({ SUPABASE_ANON_KEY: legacyPublic, SUPABASE_SERVICE_ROLE_KEY: legacySecret }, legacyPublic, legacySecret);
    expect(result.response.status).toBe(200);
    expect(result.verifiedUsers).toBe(1);
  });

  it('supports an opaque key configured through legacy variable names without treating it as a JWT', async () => {
    const result = await boot({ SUPABASE_ANON_KEY: publicKey, SUPABASE_SERVICE_ROLE_KEY: secretKey }, publicKey, secretKey);
    expect(result.response.status).toBe(200);
  });

  it('prefers modern default keys when legacy keys also exist', async () => {
    const result = await boot({ SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: publicKey }), SUPABASE_SECRET_KEYS: JSON.stringify({ default: secretKey }), SUPABASE_ANON_KEY: legacyPublic, SUPABASE_SERVICE_ROLE_KEY: legacySecret }, publicKey, secretKey);
    expect(result.response.status).toBe(200);
    expect(result.verifiedUsers).toBe(1);
  });

  it('does not print a malformed key dictionary into initialization errors', async () => {
    const failure = await boot({ SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: publicKey }), SUPABASE_SECRET_KEYS: '{private-fixture-malformed', SUPABASE_ANON_KEY: legacyPublic, SUPABASE_SERVICE_ROLE_KEY: legacySecret }, publicKey, secretKey).catch((error: Error) => error);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain('SUPABASE_SECRET_KEYS');
    expect((failure as Error).message).not.toContain('private-fixture-malformed');
  });

  it('does not treat a publishable or secret API key as a signed-in user', async () => {
    const { handler } = await boot({ SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: publicKey }), SUPABASE_SECRET_KEYS: JSON.stringify({ default: secretKey }) }, publicKey, secretKey);
    for (const headers of [new Headers({ apikey: publicKey }), new Headers({ authorization: `Bearer ${secretKey}` })]) {
      const response = await handler(new Request('https://edge.example', { method: 'POST', headers, body: JSON.stringify({ action: 'read' }) }));
      expect(response.status).toBe(401);
      expect((await response.json()).error.code).toBe('UNAUTHORIZED');
    }
  });
});
