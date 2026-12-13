import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { CookieJar } from 'tough-cookie';
import { isUuid, ownItSlugPattern } from '../domain/index.ts';
import { fetchJson, jsonObject, SourceError } from './http.ts';

const ownItApi = 'https://api.ownitmarkets.com';
export const ownItOpportunities = ownItApi + '/ui/opportunities';
const origin = 'https://ownitmarkets.com';
const statusPath = '/auth/user/status?bootstrap=1';
const sendPath = '/auth/user/magic-link';
const verifyPath = '/auth/user/magic-link/verify';
type Endpoint = typeof statusPath | typeof sendPath | typeof verifyPath | '/ui/account/usd-balance' |
  `/ui/investment-history?offset=${number}&limit=100` | `/ui/opportunities/${string}`;
const fail = (code: string): never => { throw new SourceError('ownit_' + code); };

/** A fresh client per login or refresh, with cookies only for the fixed OwnIt API origin. */
export class OwnItSession {
  private sessionId?: string;
  changed = false;
  constructor(private readonly jar = new CookieJar()) {}

  private async request(path: Endpoint, transport: typeof fetch, body?: { email: string } | { token: string }) {
    const url = ownItApi + path;
    const headers = new Headers({ origin, referer: origin + '/', accept: 'application/json' });
    if (path !== statusPath) headers.set('X-OwnIt-Protocol', '2');
    if (body) headers.set('Content-Type', 'application/json');
    if (path.startsWith('/ui/')) headers.set('X-OwnIt-Session', this.sessionId ?? fail('auth'));
    const cookie = this.jar.getCookieStringSync(url);
    if (cookie) headers.set('Cookie', cookie);
    const receive: typeof fetch = async (input, init) => {
      const response = await transport(input, init);
      for (const value of response.headers.getSetCookie()) {
        this.jar.setCookieSync(value, url);
        this.changed = true;
      }
      return response;
    };
    return jsonObject(await fetchJson(receive, url, {
      source: 'ownit', ...(path.startsWith('/ui/') ? { maxBytes: 4 * 1024 * 1024, timeoutMs: 30_000 } : { maxBytes: 65536 }),
      init: { headers, method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), cache: 'no-store' },
      status: code => {
        if (![400, 401, 403, 410, 422].includes(code)) return;
        if (path === sendPath) return 'ownit_email';
        return path === verifyPath ? 'ownit_link_invalid' : 'ownit_auth';
      }
    }), 'ownit');
  }

  async send(email: string, transport: typeof fetch) {
    const guest = await this.request(statusPath, transport);
    if (guest.guest !== true) fail('invalid_response');
    if ((await this.request(sendPath, transport, { email })).sent !== true) fail('link_invalid');
  }

  async verify(token: string, transport: typeof fetch) {
    await this.request(verifyPath, transport, { token });
  }

  async identify(transport: typeof fetch, email?: string): Promise<string> {
    const info = await this.request(statusPath, transport);
    if (info.guest === true) fail('auth');
    if (info.binding || !info.accountId) fail('unlinked');
    if (!isUuid(info.accountId) || typeof info.sessionId !== 'string' || !info.sessionId) return fail('invalid_response');
    if (email && (typeof info.email !== 'string' || info.email.toLowerCase() !== email)) fail('identity_changed');
    if (info.identity !== undefined && jsonObject(info.identity, 'ownit').id !== info.accountId) fail('identity_changed');
    this.sessionId = info.sessionId;
    return info.accountId;
  }

  history(offset: number, transport: typeof fetch) {
    return this.request(`/ui/investment-history?offset=${offset}&limit=100`, transport);
  }

  opportunity(slug: string, transport: typeof fetch) {
    if (!ownItSlugPattern.test(slug)) return fail('invalid_response');
    return this.request(`/ui/opportunities/${slug}`, transport);
  }

  cash(transport: typeof fetch) {
    return this.request('/ui/account/usd-balance', transport);
  }

  /** Authenticated per-account encryption. The instance password and the DB are both needed to reopen a session. */
  seal(password: string, accountId: string) {
    const salt = randomBytes(16), iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', scryptSync(password, salt, 32), iv);
    cipher.setAAD(Buffer.from('ownit:' + accountId));
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(this.jar.serializeSync()), 'utf8'), cipher.final()]);
    return Buffer.concat([salt, iv, cipher.getAuthTag(), encrypted]).toString('base64');
  }

  static open(ciphertext: string, password: string, accountId: string): OwnItSession {
    try {
      const data = Buffer.from(ciphertext, 'base64');
      const decipher = createDecipheriv('aes-256-gcm', scryptSync(password, data.subarray(0, 16), 32), data.subarray(16, 28));
      decipher.setAAD(Buffer.from('ownit:' + accountId));
      decipher.setAuthTag(data.subarray(28, 44));
      const json = Buffer.concat([decipher.update(data.subarray(44)), decipher.final()]).toString('utf8');
      return new OwnItSession(CookieJar.deserializeSync(json));
    } catch {
      return fail('not_configured');
    }
  }
}

function tokenFromLink(link: unknown): string {
  const url = typeof link === 'string' && link.length <= 4096 ? URL.parse(link.trim()) : null;
  if (!url || url.origin !== origin || url.username || url.password || url.pathname !== '/auth/continue') return fail('link_invalid');
  const params = new URLSearchParams(url.hash ? url.hash.slice(1) : url.search);
  const token = params.get('token');
  if (!token || params.has('change') || params.has('google') || params.getAll('token').length !== 1) return fail('link_invalid');
  return token;
}

/** Only the opaque request ID leaves the server. Pending sign-ins expire and are consumed before verification. */
export function ownItSignIns(transport: typeof fetch) {
  const pending = new Map<string, { id: string; email: string; session: OwnItSession; until: number }>();
  let nextSend = 0;
  return {
    async send(ownerId: string, accountId: unknown, input: unknown) {
      const email = typeof input === 'string' ? input.trim().toLowerCase() : '';
      if (!isUuid(accountId) || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail('email');
      const now = Date.now();
      if (nextSend > now) fail('rate_limited');
      nextSend = now + 10_000;
      for (const [key, entry] of pending) if (entry.until <= now) pending.delete(key);
      const session = new OwnItSession();
      await session.send(email, transport);
      const id = crypto.randomUUID();
      pending.set(ownerId + ':' + accountId, { id, email, session, until: now + 10 * 60_000 });
      return { requestId: id };
    },
    async finish(ownerId: string, accountId: string, input: unknown) {
      const key = ownerId + ':' + accountId;
      const entry = pending.get(key);
      const { requestId, link } = jsonObject(input, 'ownit');
      if (!entry || entry.until <= Date.now() || entry.id !== requestId) return fail('link_expired');
      const token = tokenFromLink(link);
      pending.delete(key);
      await entry.session.verify(token, transport);
      const id = await entry.session.identify(transport, entry.email);
      return { session: entry.session, id };
    }
  };
}
