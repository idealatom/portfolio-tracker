import { Decimal } from '../domain/decimal.ts';
import { debankSourceAgeMs, reconciliationTolerance } from '../domain/valuation.ts';
import { parse, type HTMLElement } from 'node-html-parser';
import { chains } from '../catalog.ts';
import type { Quote } from '../domain/types.ts';
import { readBoundedText } from './http.ts';
import { safeIconUrl } from '../shared/icon-origins.ts';

export const DEBANK_PARSER_VERSION = 'debank-dom-v5';

export class SourceError extends Error {
  constructor(public readonly code: string, public readonly retryAfter: string | null = null) { super(code); }
}

export function retryAfter(response: Response, now: Date): string | null {
  const value = response.headers.get('retry-after');
  const timestamp = value && /^\d+(?:\.\d+)?$/.test(value) ? now.getTime() + Number(value) * 1000 : Date.parse(value ?? '');
  return Number.isFinite(timestamp) && timestamp > now.getTime() && timestamp < 8.64e15 ? new Date(timestamp).toISOString() : null;
}

export interface DeBankPosition {
  source_id: string;
  name: string;
  symbol: string | null;
  chain_id: string | null;
  provider_chain_id: string | null;
  contract_address: string | null;
  native: boolean;
  protocol: string | null;
  /** Protocol panel or lending side, e.g. Staked, Supplied or Borrowed. */
  pool?: string | null;
  icon_url: string | null;
  protocol_icon_url?: string | null;
  value_usd: string;
  quantity: string | null;
  precision: 'rounded';
  rounding_error_usd: string;
}

export interface DeBankResult {
  address: string;
  fetched_at: string;
  source_updated_at: string | null;
  source_age: string | null;
  parser_version: string;
  status: 'ok' | 'partial' | 'blocked' | 'layout_changed' | 'timeout' | 'quota_exceeded';
  total_usd: string | null;
  precision: 'rounded' | 'less_than' | null;
  total_rounding_error_usd: string | null;
  total_upper_bound_usd: string | null;
  positions: DeBankPosition[];
  detail_complete: boolean;
  reconciliation_delta: string | null;
  reconciliation_warning: boolean;
  duration_ms: number;
  browser_ms_used: number | null;
  quota_uncertain: boolean;
  retry_after: string | null;
  error_code: string | null;
}

function emptyDeBank(address: string, fetchedAt: string): DeBankResult {
  return {
    address: /^0x[\da-f]{40}$/i.test(address) ? address.toLowerCase() : '',
    fetched_at: fetchedAt, source_updated_at: null, source_age: null,
    parser_version: DEBANK_PARSER_VERSION, status: 'layout_changed', total_usd: null,
    precision: null, total_rounding_error_usd: null, total_upper_bound_usd: null,
    positions: [], detail_complete: false, reconciliation_delta: null,
    reconciliation_warning: false, duration_ms: 0, browser_ms_used: null,
    quota_uncertain: true, retry_after: null, error_code: null
  };
}

export async function fetchFx(currencies: string[], fetchImpl: typeof fetch = fetch, now = new Date()): Promise<Quote[]> {
  const requested = new Set(currencies.map((code) => code.trim().toUpperCase()).filter((code) => /^[A-Z]{3}$/.test(code)));
  const fetchedAt = now.toISOString();
  const quotes: Quote[] = [];
  if (requested.delete('USD')) {
    quotes.push({ id: 'fx:USD', instrumentId: null, currency: 'USD', price: '1', kind: 'fx', source: 'USD identity', observedAt: fetchedAt, fetchedAt, dataDate: fetchedAt.slice(0, 10), stale: false });
  }
  if (!requested.size) return quotes;
  let response: Response | undefined;
  let body = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, attempt * 250));
    try {
      // Fetch the supported set once: an unsupported requested currency cannot reject the whole batch.
      response = await fetchImpl('https://api.frankfurter.dev/v2/rates?base=USD&expand=providers', { redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { accept: 'application/json' } });
    } catch {
      if (attempt === 2) throw new SourceError('fx_unavailable');
      continue;
    }
    if (response.status === 429) throw new SourceError('fx_rate_limited', retryAfter(response, now));
    if (response.ok) {
      try { body = await readBoundedText(response, 256_000); } catch (error) {
        if (error instanceof Error && error.message === 'body_too_large') throw new SourceError('fx_invalid_response');
        if (attempt === 2) throw new SourceError('fx_unavailable');
        continue;
      }
      break;
    }
    if (response.status < 500) break;
    await response.body?.cancel().catch(() => undefined);
  }
  if (!response?.ok) throw new SourceError('fx_unavailable');
  let rows: unknown;
  try { rows = JSON.parse(body); } catch { throw new SourceError('fx_invalid_response'); }
  if (!Array.isArray(rows)) throw new SourceError('fx_invalid_response');
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row || typeof row !== 'object' || row.base !== 'USD' || !requested.has(row.quote) || seen.has(row.quote)) continue;
    const date = typeof row.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.date) ? new Date(`${row.date}T00:00:00.000Z`) : null;
    if (!date || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== row.date || date > now) continue;
    if (!['string', 'number'].includes(typeof row.rate) || !/^\d+(?:\.\d+)?$/.test(String(row.rate))) continue;
    const rate = new Decimal(row.rate);
    if (!rate.isFinite() || !rate.gt(0)) continue;
    seen.add(row.quote);
    const providers = Array.isArray(row.providers) ? row.providers.flatMap((provider: unknown) =>
      provider && typeof provider === 'object' && 'key' in provider && typeof provider.key === 'string'
        && /^[a-z\d_-]{1,32}$/i.test(provider.key) && !('excluded' in provider && provider.excluded === true) ? [provider.key] : []).join(', ') : '';
    quotes.push({ id: `fx:${row.quote}`, instrumentId: null, currency: row.quote, price: new Decimal(1).div(rate).toFixed(), kind: 'fx', source: `Frankfurter v2${providers ? ` (${providers})` : ' (reference)'}`, observedAt: date.toISOString(), fetchedAt, dataDate: row.date, stale: false });
  }
  return quotes;
}

export function parseDeBank(html: string, address: string, fetchedAt: string): DeBankResult {
  const result = emptyDeBank(address, fetchedAt);
  if (!result.address) return { ...result, status: 'blocked', error_code: 'invalid_address' };
  if (!html.trim() || html.length > 8_000_000) return { ...result, error_code: 'invalid_dom' };
  const dom = parse(html, { blockTextElements: { script: false, style: false, noscript: false } });
  for (const element of dom.querySelectorAll('script, style, noscript, template, [hidden], [aria-hidden="true"]:not(img)')) element.remove();
  for (const element of dom.querySelectorAll('[style]')) if (/(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(element.getAttribute('style') ?? '')) element.remove();
  const text = dom.structuredText.replace(/\u00a0/g, ' ');
  if (/captcha|verify (?:you are|that you are) human|access denied|sign in to (?:view|continue)|log ?in (?:to view|required)/i.test(text)) return { ...result, status: 'blocked', error_code: 'source_blocked' };
  if (/updating data|loading (?:portfolio|data)|failed to load|something went wrong/i.test(text) || dom.querySelector('[aria-busy="true"], [class*="skeleton"]')) return { ...result, status: 'partial', error_code: 'source_not_ready' };
  if (/\bproxy (?:wallet|address)|combined wallets|includes linked wallets/i.test(text)) return { ...result, error_code: 'coverage_unverified' };
  const profileAddresses = dom.querySelectorAll('[class*="HeaderInfo_address__"]');
  if (profileAddresses.length !== 1 || profileAddresses[0].text.trim().toLowerCase() !== result.address) return { ...result, error_code: 'address_mismatch' };
  const selectedChains = dom.querySelectorAll('[class*="ChainPopover_chainLable__"][class*="ChainPopover_isSelected__"]');
  const allChains = selectedChains.length === 1 && /^All Chain$/i.test(selectedChains[0].querySelector('[class*="ChainPopover_chainLableText__"]')?.text.trim() ?? '');
  if (!allChains) return { ...result, error_code: 'coverage_unverified' };
  const updated = text.match(/Data updated\s*(just now|[\d.,]+\s*(?:secs?|seconds?|mins?|minutes?|hrs?|hours?|days?)\s+ago)?/i);
  if (!updated) return { ...result, status: 'partial', error_code: 'source_not_ready' };
  result.source_age = updated[1] ?? null;
  const sourceAgeMs = debankSourceAgeMs(result.source_age);
  if (sourceAgeMs === null) return { ...result, status: 'partial', error_code: 'source_age_unknown' };
  if (sourceAgeMs >= 5 * 60_000) return { ...result, status: 'partial', error_code: 'source_stale' };

  const amount = (raw: string) => {
    const match = raw.trim().replace(/\u2212/g, '-').match(/^(<\s*)?(-)?\$\s*(-)?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*([KMB])?$/i);
    if (!match || (match[2] && match[3])) return null;
    const number = match[4].replaceAll(',', '');
    if (number.length > 100) return null;
    const multiplier = new Decimal(match[5] ? ({ K: '1000', M: '1000000', B: '1000000000' }[match[5].toUpperCase()] ?? '1') : '1');
    const value = new Decimal(number).times(multiplier).times(match[2] || match[3] ? -1 : 1);
    if (match[1] && value.lte(0)) return null;
    const error = multiplier.times(new Decimal(10).pow(-(number.split('.')[1]?.length ?? 0))).div(2);
    return { value: value.toFixed(), error: error.toFixed(), lessThan: Boolean(match[1]) };
  };
  const totals = dom.querySelectorAll('[class*="HeaderInfo_totalAssetInner__"]');
  if (totals.length !== 1) return { ...result, error_code: 'ambiguous_total' };
  const total = amount(totals[0].childNodes.filter((node) => node.nodeType === 3).map((node) => node.text).join(''));
  if (!total) return { ...result, error_code: 'invalid_total' };
  if (total.lessThan) return { ...result, status: 'partial', precision: 'less_than', total_upper_bound_usd: total.value, error_code: 'total_below_display_precision' };
  const explicitlyEmpty = /no assets found|no assets (?:in|on) (?:this )?(?:wallet|address)|empty portfolio/i.test(text);
  if (new Decimal(total.value).isZero() && !explicitlyEmpty) return { ...result, status: 'partial', error_code: 'zero_unverified' };
  result.total_usd = total.value;
  result.precision = 'rounded';
  result.total_rounding_error_usd = total.error;

  const wallets = dom.querySelectorAll('[class*="TokenWallet_container__"]');
  if (wallets.length !== 1 && !explicitlyEmpty) return { ...emptyDeBank(address, fetchedAt), error_code: 'wallet_layout_changed' };
  const wallet = wallets[0];
  const headers = wallet?.querySelectorAll('.db-table-headerItem').map((element) => element.text.trim()) ?? [];
  const valueIndex = headers.indexOf('USD Value');
  const quantityIndex = headers.indexOf('Amount');
  const ids = new Set<string>();
  const duplicates = new Set<string>();
  const logo = (element: HTMLElement) => {
    for (const image of element.querySelectorAll('img')) {
      for (const attribute of ['data-src', 'src']) {
        const url = safeIconUrl(image.getAttribute(attribute));
        if (url) return url;
      }
    }
    return null;
  };
  const tokenLinks = (element: HTMLElement) => element.querySelectorAll('a[href]').flatMap((link) => {
      try {
        const url = new URL(link.getAttribute('href') ?? '', 'https://debank.com');
        if (url.origin !== 'https://debank.com' || url.search || url.hash) return [];
        const match = url.pathname.match(/^\/token\/([a-z\d_-]+)\/(0x[\da-f]{40}|[a-z][a-z\d_-]*)\/?$/i);
        return match ? [{ link, chain: match[1].toLowerCase(), token: match[2].toLowerCase() }] : [];
      } catch { return []; }
    });
  const quantityAmount = (raw: string) => {
    const normal = raw.trim().replace(/0\.0([₀₁₂₃₄₅₆₇₈₉]+)(\d+)/, (_, zeros: string, digits: string) => {
      const count = Number([...zeros].map((char) => '₀₁₂₃₄₅₆₇₈₉'.indexOf(char)).join(''));
      return count > 0 && count <= 80 ? `0.${'0'.repeat(count)}${digits}` : 'invalid';
    });
    return /^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(normal) && normal.length <= 100 ? new Decimal(normal.replaceAll(',', '')).toFixed() : null;
  };
  for (const row of wallet?.querySelectorAll('.db-table-row') ?? []) {
    const tokens = tokenLinks(row);
    const cells = row.children.filter((cell) => cell.classList.contains('db-table-cell'));
    const value = valueIndex < 0 || cells.length !== headers.length ? null : amount(cells[valueIndex].text);
    if (tokens.length !== 1 || !value || value.lessThan || new Decimal(value.value).isNegative()) continue;
    const entry = tokens[0];
    const sourceId = `token:${entry.chain}:${entry.token}`;
    if (ids.has(sourceId)) { duplicates.add(sourceId); continue; }
    ids.add(sourceId);
    const chain = chains.find((chain) => chain.debankId === entry.chain);
    const native = entry.token === entry.chain;
    const contract = /^0x[\da-f]{40}$/.test(entry.token) ? entry.token : null;
    const identified = Boolean(chain && (contract || native));
    const symbol = entry.link.text.trim().slice(0, 80);
    const rawQuantity = quantityIndex < 0 ? null : cells[quantityIndex]?.text.trim();
    const quantity = rawQuantity ? quantityAmount(rawQuantity) : null;
    const iconUrl = logo(entry.link) ?? logo(cells[0]);
    result.positions.push({ source_id: sourceId, name: identified ? symbol : 'Unidentified crypto position', symbol: identified ? symbol : null, chain_id: chain?.id ?? null, provider_chain_id: entry.chain, contract_address: contract, native, protocol: null, icon_url: iconUrl, value_usd: value.value, quantity, precision: 'rounded', rounding_error_usd: value.error });
  }
  for (const title of dom.querySelectorAll('[class*="ProjectTitle_projectTitle__"][id]')) {
    const id = title.id;
    if (id === 'Wallet' || !/^[a-z_][a-z\d_-]{0,99}$/.test(id)) continue;
    const valueElements = title.querySelectorAll('.projectTitle-number');
    const value = valueElements.length === 1 ? amount(valueElements[0].text) : null;
    if (!value || value.lessThan) continue;
    const sourceId = `protocol:${id}`;
    if (ids.has(sourceId)) { duplicates.add(sourceId); continue; }
    ids.add(sourceId);
    const project = title.closest('[class*="Project_project__"]');
    const projectChains = new Set(project ? tokenLinks(project).map(token => token.chain) : []);
    const chain = chains.find((chain) => id.startsWith(`${chain.debankId}_`)) ?? (projectChains.size === 1 ? chains.find(chain => projectChains.has(chain.debankId)) : undefined);
    const name = title.querySelector('[class*="ProjectTitle_name__"]')?.text.trim().slice(0, 200);
    if (!name) continue;
    const panels = [...new Set(project?.querySelectorAll('[class*="BookMark_bookmark__"]').map(element => element.text.trim().slice(0, 60)).filter(Boolean) ?? [])];
    // Without a verifiable token breakdown, keep one net position named after its protocol.
    const position: DeBankPosition = { source_id: sourceId, name, symbol: null, chain_id: chain?.id ?? null, provider_chain_id: chain?.debankId ?? null, contract_address: null, native: false, protocol: name, pool: panels.join(' · ').slice(0, 120) || null, icon_url: null, protocol_icon_url: logo(title), value_usd: value.value, quantity: null, precision: 'rounded', rounding_error_usd: value.error };
    const detailRows = project?.querySelectorAll('[class*="table_contentRow__"]') ?? [];
    const details = detailRows.flatMap((row) => {
      const labels = row.parentNode?.parentNode?.querySelector('[class*="table_header__"]')?.children.map(cell => cell.text.trim()) ?? [];
      if (row.children.length !== labels.length) return [];
      const balance = row.children[labels.indexOf('Balance')];
      const usd = row.children[labels.indexOf('USD Value')];
      const tokens = tokenLinks(row);
      const entry = tokens[0];
      const balanceTokens = balance ? tokenLinks(balance) : [];
      const rowValue = usd ? amount(usd.text) : null;
      if (!entry || tokens.some(token => token.chain !== entry.chain || token.token !== entry.token) || balanceTokens.length !== 1 || !rowValue || rowValue.lessThan || new Decimal(rowValue.value).isNegative()) return [];
      const quantity = quantityAmount(balanceTokens[0].link.parentNode!.childNodes.filter(node => node.nodeType === 3).map(node => node.text).join(''));
      const tokenChain = chains.find(chain => chain.debankId === entry.chain);
      if (quantity === null || !tokenChain || (!/^0x[\da-f]{40}$/.test(entry.token) && entry.token !== entry.chain)) return [];
      // Lending tables label their first column Supplied/Borrowed; other tables use a Pool column and a panel bookmark.
      const role = labels[0] && labels[0] !== 'Pool' ? labels[0].slice(0, 60) : null;
      const debt = /^(?:borrow(?:ed)?|debt)$/i.test(role ?? '');
      const panel = row.closest('[class*="Panel_container__"]')?.querySelector('[class*="BookMark_bookmark__"]')?.text.trim().slice(0, 60) || null;
      return [{ ...entry, chainId: tokenChain.id, quantity, debt, pool: role ?? panel, value: { ...rowValue, value: debt ? new Decimal(rowValue.value).negated().toFixed() : rowValue.value }, icon: logo(row.children[labels.indexOf('Pool')] ?? row.children[0]) ?? (entry.link.parentNode ? logo(entry.link.parentNode) : null) }];
    });
    const components = new Map<string, typeof details>();
    for (const detail of details) {
      const key = `${detail.debt ? 'debt' : 'supply'}:${detail.chain}:${detail.token}`;
      components.set(key, [...components.get(key) ?? [], detail]);
    }
    const sum = details.reduce((sum, detail) => sum.plus(detail.value.value), new Decimal(0));
    const tolerance = details.reduce((sum, detail) => sum.plus(detail.value.error), new Decimal(value.error));
    const verified = details.length > 0 && details.length === detailRows.length && details.every(detail => !chain || chain.id === detail.chainId) && sum.minus(value.value).abs().lte(tolerance);
    const component = (key: string, rows: typeof details): DeBankPosition => {
      const [first] = rows;
      const symbol = first.link.text.trim().slice(0, 80);
      return { source_id: components.size === 1 ? sourceId : `${sourceId}:${key}`, name: symbol, symbol, chain_id: first.chainId, provider_chain_id: first.chain,
        contract_address: first.token.startsWith('0x') ? first.token : null, native: first.token === first.chain, protocol: name,
        pool: [...new Set(rows.map(row => row.pool).filter(Boolean))].join(' · ').slice(0, 120) || null,
        icon_url: first.icon, protocol_icon_url: position.protocol_icon_url, precision: 'rounded',
        value_usd: rows.reduce((sum, row) => sum.plus(row.value.value), new Decimal(0)).toFixed(),
        rounding_error_usd: rows.reduce((sum, row) => sum.plus(row.value.error), new Decimal(0)).toFixed(),
        quantity: rows.reduce((sum, row) => sum.plus(row.quantity), new Decimal(0)).toFixed() };
    };
    if (!verified) { result.positions.push(position); continue; }
    // A single component keeps the protocol ID so existing position history continues.
    if (components.size === 1) { const [[key, rows]] = components; result.positions.push({ ...component(key, rows), value_usd: value.value, rounding_error_usd: value.error }); continue; }
    for (const [key, rows] of components) {
      const entry = component(key, rows);
      if (ids.has(entry.source_id)) duplicates.add(entry.source_id);
      ids.add(entry.source_id);
      result.positions.push(entry);
    }
  }
  result.positions = result.positions.filter((position) => !duplicates.has(position.source_id));
  if (explicitlyEmpty && result.positions.length) return { ...emptyDeBank(address, fetchedAt), error_code: 'contradictory_empty_state' };
  const sum = result.positions.reduce((total, position) => total.plus(position.value_usd), new Decimal(0));
  const delta = new Decimal(result.total_usd).minus(sum);
  const rounding = result.positions.reduce((sum, position) => sum.plus(position.rounding_error_usd), new Decimal(total.error));
  const tolerance = reconciliationTolerance(result.total_usd, rounding.toFixed());
  result.reconciliation_delta = delta.toFixed();
  result.reconciliation_warning = delta.abs().gt(tolerance);
  // Equal visible rows cannot prove that hidden tokens, protocols, or proxy exposure were included.
  result.detail_complete = explicitlyEmpty && new Decimal(result.total_usd).isZero() && !/not displayed|show all|hidden/i.test(text);
  result.status = result.detail_complete ? 'ok' : 'partial';
  return result;
}

export async function fetchDeBank(address: string, config: { cloudflareAccountId: string; apiToken: string; fetchImpl?: typeof fetch; now?: () => Date }): Promise<DeBankResult> {
  const now = config.now ?? (() => new Date());
  const startedAt = now();
  const result = emptyDeBank(address, startedAt.toISOString());
  if (!result.address) return { ...result, status: 'blocked', error_code: 'invalid_address', browser_ms_used: 0, quota_uncertain: false };
  if (!/^[\da-f]{32}$/i.test(config.cloudflareAccountId) || !config.apiToken.trim()) return { ...result, status: 'blocked', error_code: 'provider_not_configured', browser_ms_used: 0, quota_uncertain: false };
  const url = `https://debank.com/profile/${result.address}`;
  let measured: number | null = null;
  try {
    const response = await (config.fetchImpl ?? fetch)(`https://api.cloudflare.com/client/v4/accounts/${config.cloudflareAccountId}/browser-rendering/content?cacheTTL=0`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(55_000),
      headers: { authorization: `Bearer ${config.apiToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ url, gotoOptions: { waitUntil: 'networkidle2', timeout: 15_000 }, waitForTimeout: 15_000, actionTimeout: 25_000 })
    });
    const metric = response.headers.get('x-browser-ms-used');
    measured = metric !== null && /^\d+(?:\.\d+)?$/.test(metric) && Number.isFinite(Number(metric)) ? Math.ceil(Number(metric)) : null;
    result.browser_ms_used = measured;
    result.quota_uncertain = measured === null;
    result.duration_ms = Math.max(0, now().getTime() - startedAt.getTime());
    if (response.status === 429) {
      return { ...result, status: 'quota_exceeded', error_code: 'provider_rate_limited', retry_after: retryAfter(response, now()) };
    }
    if (!response.ok) return { ...result, status: response.status === 408 || response.status === 504 ? 'timeout' : 'blocked', error_code: 'provider_unavailable' };
    const raw = JSON.parse(await readBoundedText(response, 8_000_000)) as { success?: boolean; result?: unknown; meta?: { finalUrl?: unknown } };
    if (!raw || raw.success !== true || typeof raw.result !== 'string') return { ...result, error_code: 'provider_invalid_response' };
    if (raw.meta?.finalUrl && raw.meta.finalUrl !== url && raw.meta.finalUrl !== `${url}/`) return { ...result, status: 'blocked', error_code: 'source_redirect' };
    return { ...parseDeBank(raw.result, result.address, now().toISOString()), browser_ms_used: measured, quota_uncertain: measured === null, duration_ms: Math.max(0, now().getTime() - startedAt.getTime()) };
  } catch (error) {
    const timeout = error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name);
    return { ...result, status: timeout ? 'timeout' : 'blocked', error_code: timeout ? 'provider_timeout' : 'provider_unavailable', browser_ms_used: measured, quota_uncertain: measured === null, duration_ms: Math.max(0, now().getTime() - startedAt.getTime()) };
  }
}
