import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { Decimal, isDecimal, newObservation, newPosition } from '../domain/index.ts';
import type { Account, PortfolioData } from '../domain/types.ts';
import { ownItIconOrigin, safeIconUrl } from '../shared/icon-origins.ts';
import { fetchJson, jsonObject, SourceError, withBudget } from './http.ts';
import type { SyncContext, SyncOutcome } from './types.ts';

const source = 'romanson';
const origin = 'https://romansoninvest.com';
const api = origin + '/ipo/api';
const invalid = () => new SourceError('romanson_invalid_response');
const object = (value: unknown) => jsonObject(value, source);
type Doc = ReturnType<typeof object>;
interface Credentials { login: string; password: string }
interface Balance { id: string; name: string; valueUsd: string; iconUrl?: string }

export function parseRomansonCredentials(value: unknown): Credentials | undefined {
  if (!value || typeof value !== 'object') return;
  const { login, password } = value as Partial<Credentials>;
  if (typeof login !== 'string' || !login.trim() || login.trim().length > 128
      || typeof password !== 'string' || !password || password.length > 256) return;
  return { login: login.trim(), password };
}

/** Per-record encryption keeps passwords out of exports and unreadable in a database dump alone. */
export function sealRomansonPassword(password: string, portfolioPassword: string, accountId: string): string {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', scryptSync(portfolioPassword, salt, 32), iv);
  cipher.setAAD(Buffer.from(accountId));
  const encrypted = Buffer.concat([cipher.update(password, 'utf8'), cipher.final()]);
  return Buffer.concat([salt, iv, cipher.getAuthTag(), encrypted]).toString('base64');
}

function openPassword(ciphertext: string, portfolioPassword: string, accountId: string): string {
  try {
    const data = Buffer.from(ciphertext, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', scryptSync(portfolioPassword, data.subarray(0, 16), 32), data.subarray(16, 28));
    decipher.setAAD(Buffer.from(accountId));
    decipher.setAuthTag(data.subarray(28, 44));
    return Buffer.concat([decipher.update(data.subarray(44)), decipher.final()]).toString('utf8');
  } catch {
    throw new SourceError('romanson_not_configured');
  }
}

function documents(value: unknown): Map<string, Doc> {
  if (!Array.isArray(value)) throw invalid();
  const result = new Map<string, Doc>();
  for (const row of value) {
    if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== 'string' || !row[0] || row[0].length > 300 || result.has(row[0])) throw invalid();
    result.set(row[0], object(row[1]));
  }
  return result;
}

function amount(value: unknown) {
  if (value == null || value === '') return null;
  const text = typeof value === 'number' ? new Decimal(value).toFixed() : value;
  if (!isDecimal(text)) throw invalid();
  return new Decimal(text);
}

function list(value: unknown): string[] {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) throw invalid();
  return value;
}

/** Bring linked-wallet rows up to date the way the site does on page open, without saving to Romanson. */
function applyAllocations(positions: Map<string, Doc>, deals: Map<string, Doc>, allocations: Map<string, Doc>, wallets: Set<string>, ignored: Set<string>) {
  const manualDeals = new Set([...positions].filter(([id, row]) => !id.startsWith('_') && !row.wallet).map(([, row]) => row.dealId));
  for (const [dealId, doc] of allocations) {
    if (!deals.has(dealId)) continue;
    if (!Array.isArray(doc.rows)) throw invalid();
    for (const row of doc.rows) {
      if (!Array.isArray(row) || typeof row[0] !== 'string') throw invalid();
      if (!wallets.has(row[0])) continue;
      const id = `w-${row[0]}-${dealId}`, saved = positions.get(id);
      if (ignored.has(id) || (!saved && manualDeals.has(dealId))) continue;
      const invested = amount(row[3]);
      if (!invested || typeof row[6] !== 'string') throw invalid();
      const previous = saved?.onchain == null ? {} : object(saved.onchain);
      const approved = amount(row[5]);
      const refund = row[6] === 'hidden' ? amount(previous.refund) ?? new Decimal(0)
        : Decimal.max(0, invested.minus(approved ?? invested));
      // Preserve a user's manual corrections, including corrections to imported rows.
      const keep = (field: 'invested' | 'refund', next: InstanceType<typeof Decimal>) => {
        const stored = amount(saved?.[field]) ?? new Decimal(0);
        const prior = amount(previous[field]) ?? new Decimal(0);
        return !saved || stored.eq(prior) ? next.toFixed() : stored.toFixed();
      };
      positions.set(id, { ...saved, dealId, invested: keep('invested', invested), refund: keep('refund', refund) });
    }
  }
}

const fxFields: Record<string, string> = { CNY: 'fxNow', HKD: 'fxHkd', INR: 'fxInr' };

function activeBalances(positions: Map<string, Doc>, deals: Map<string, Doc>, market: Doc): Balance[] {
  const balances: Balance[] = [];
  for (const [id, row] of positions) {
    if (id.startsWith('_')) continue;
    const deal = typeof row.dealId === 'string' ? deals.get(row.dealId) : undefined;
    if (!deal || typeof deal.name !== 'string' || !deal.name.trim() || deal.name.length > 200) throw invalid();
    // The same active filter and net USD valuation as “Мои инвестиции”.
    if (deal.phase === 'refunded' || row.receivedDate || amount(row.exitPriceOverride) !== null || amount(deal.exitPrice) !== null) continue;
    const invested = amount(row.invested);
    if (!invested) throw invalid();
    const net = Decimal.max(0, invested.minus(amount(row.refund) ?? 0));
    if (net.isZero()) continue;
    const fee = amount(deal.flatFeePct) ?? new Decimal(0), carry = amount(deal.carryPct) ?? new Decimal(0);
    if (fee.gt(100) || carry.gt(100)) throw invalid();
    const current = amount(deal.currentPrice), entryOverride = amount(row.entryPriceOverride);
    const fxEntry = amount(deal.fxEntry);
    const fxNow = typeof deal.currency === 'string' && Object.hasOwn(fxFields, deal.currency) ? amount(market[fxFields[deal.currency]]) : null;
    const entry = entryOverride && row.pxCcy === 'USD' && deal.currency !== 'USD'
      ? entryOverride.times([fxEntry, fxNow].find(rate => rate?.gt(0)) ?? 1) : entryOverride ?? amount(deal.entryPrice);
    let multiple = new Decimal(1);
    if (entry?.gt(0) && current?.gt(0)) {
      multiple = current.div(entry);
      if (deal.currency !== 'USD' && fxEntry?.gt(0) && fxNow?.gt(0)) multiple = multiple.times(fxEntry).div(fxNow);
    }
    const gross = net.times(new Decimal(1).minus(fee.div(100))).times(multiple);
    const value = gross.minus(Decimal.max(0, gross.minus(net)).times(carry.div(100)));
    balances.push({ id, name: deal.name.trim(), valueUsd: value.toDecimalPlaces(2).toFixed() });
  }
  return balances;
}

/** A company's IPO, pre-IPO and secondary rounds can use the same mark. */
const companyName = (name: string) => name.trim().toLowerCase().replace(/ \((add|ipo|secondary)\)$/, '').replace(/ (pre-ipo|ipo)$/, '');

async function addOwnItIcons(balances: Balance[], transport: typeof fetch) {
  if (!balances.length) return;
  try {
    const catalog = object(await fetchJson(transport, 'https://api.ownitmarkets.com/ui/opportunities?status=ALL&limit=100', {
      source: 'ownit', maxBytes: 2 * 1024 * 1024, timeoutMs: 5_000
    }));
    if (!Array.isArray(catalog.items)) return;
    const icons = new Map<string, string | null>();
    for (const record of catalog.items) {
      const { name, content } = record ?? {};
      const path = content?.image?.src;
      if (typeof name !== 'string' || typeof path !== 'string' || !path.startsWith('/images/')) continue;
      const url = safeIconUrl(ownItIconOrigin + path);
      if (!url) continue;
      const key = companyName(name);
      icons.set(key, !icons.has(key) || icons.get(key) === url ? url : null);
    }
    for (const balance of balances) {
      const iconUrl = icons.get(companyName(balance.name));
      if (iconUrl) balance.iconUrl = iconUrl;
    }
  } catch (error) {
    // Logos are display metadata; their catalog cannot change a position's balance.
    if (!(error instanceof SourceError)) throw error;
  }
}

/** Sign in through the site's ordinary login and read the JSON used by its investment page. */
export async function fetchRomansonBalances(credentials: Credentials, transport: typeof fetch) {
  const request = withBudget(transport, 25_000);
  let cookie = '';
  const signIn: typeof fetch = async (url, init) => {
    const response = await request(url, init);
    cookie = response.headers.getSetCookie().map(header => header.split(';', 1)[0]).join('; ');
    return response;
  };
  const login = object(await fetchJson(signIn, api + '/auth', {
    source, maxBytes: 8192,
    status: status => status === 403 ? 'romanson_sign_in_refused' : [400, 401].includes(status) ? 'romanson_auth' : undefined,
    init: {
      method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify({ action: 'login', ...credentials })
    }
  }));
  const user = object(login.user);
  if (typeof user.login !== 'string' || !user.login.trim() || user.login.length > 128 || !cookie) throw invalid();

  const get = (params: Record<string, string>) => fetchJson(request, api + '/db?' + new URLSearchParams(params), {
    source, maxBytes: 4 * 1024 * 1024,
    status: status => [401, 403].includes(status) ? 'romanson_positions_denied' : undefined,
    init: { headers: { cookie }, cache: 'no-store' }
  });
  const [portfolio, catalog] = await Promise.all([
    get({ col: 'positions' }), get({ watch: 'deals,meta/market', since: '{}' })
  ]);
  const positions = documents(object(portfolio).docs);
  const catalogData = object(object(catalog).out);
  const deals = documents(catalogData.deals);
  const meta = positions.get('_wallets');
  if (meta) {
    const wallets = new Set(list(meta.wallets));
    if (wallets.size) {
      const allocations = documents(object(await get({ col: 'alloc' })).docs);
      if (!allocations.size) throw invalid();
      applyAllocations(positions, deals, allocations, wallets, new Set(list(meta.ignored ?? [])));
    }
  }
  const balances = activeBalances(positions, deals, object(catalogData['meta/market']));
  await addOwnItIcons(balances, transport);
  return { login: user.login, balances };
}

export function applyRomansonBalances(state: PortfolioData, account: Account, balances: Balance[], now: string) {
  const { id: accountId, ownerId } = account;
  const observation = newObservation({ id: crypto.randomUUID(), ownerId, accountId, source, observedAt: now, fetchedAt: now,
    parserVersion: 'romanson-v1', detailComplete: true });
  const previous = new Map(state.positions.filter(row => row.accountId === accountId && row.source === source).map(row => [row.pool, row]));
  for (const balance of balances) {
    const old = previous.get(balance.id);
    const next = newPosition({ id: old?.id ?? crypto.randomUUID(), ownerId, accountId, name: balance.name,
      assetType: 'private', valuationMode: 'manual_total', manualTotalValue: balance.valueUsd, source, pool: balance.id,
      iconUrl: balance.iconUrl ?? old?.iconUrl, locked: true,
      observedAt: now, priceObservedAt: now, observationId: observation.id, version: (old?.version ?? 0) + 1 });
    if (old) Object.assign(old, next); else state.positions.push(next);
    previous.delete(balance.id);
  }
  for (const row of previous.values()) {
    if (!row.closed) Object.assign(row, { closed: true, manualTotalValue: '0', observedAt: now,
      priceObservedAt: now, observationId: observation.id, version: row.version + 1 });
  }
  Object.assign(account, { totalObservedAt: now, observationId: observation.id, detailComplete: true, stale: false });
  state.observations.push(observation);
  return observation;
}

export async function refreshRomansonAccount(account: Account, { state, rpc, config, transport, errors, manual }: SyncContext): Promise<SyncOutcome> {
  const current = state.accounts.find(row => row.id === account.id && row.version === account.version);
  if (!current) {
    errors.push({ source, accountId: account.id, code: 'romanson_account_changed' });
    return {};
  }
  const claim = await rpc<{ status: 'missing' | 'cooldown'; retryAfter?: string } | { status: 'ready'; encryptedPassword: string; login: string }>(
    'claim_romanson_refresh', { p_owner_id: account.ownerId, p_account_id: account.id, p_manual: manual }
  );
  if (claim.status !== 'ready') {
    if (claim.status === 'missing' || manual) errors.push({ source, accountId: account.id,
      code: claim.status === 'missing' ? 'romanson_not_configured' : 'romanson_cooldown', retryAfter: claim.retryAfter });
    return {};
  }
  try {
    const password = openPassword(claim.encryptedPassword, config.password, account.id);
    const result = await fetchRomansonBalances({ login: claim.login, password }, transport);
    if (result.login !== claim.login) throw new SourceError('romanson_identity_changed');
    const observation = applyRomansonBalances(state, current, result.balances, new Date().toISOString());
    current.version++;
    return { observation };
  } catch (error) {
    if (!(error instanceof SourceError)) throw error;
    errors.push({ source, accountId: account.id, code: error.code, retryAfter: error.retryAfter });
    return {};
  }
}
