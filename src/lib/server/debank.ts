import { Decimal } from '../domain/decimal.ts';
import { canSyncWallet } from '../domain/accounts.ts';
import { newInstrument, newObservation, newPosition } from '../domain/records.ts';
import type { Account } from '../domain/types.ts';
import { debankObservationStale, debankSourceAgeMs, reconciliationTolerance } from '../domain/valuation.ts';
import { parse, type HTMLElement } from 'node-html-parser';
import { chains } from '../catalog.ts';
import { safeIconUrl } from '../shared/icon-origins.ts';
import { stableUuid } from './hash.ts';
import { sourceProblem, withBudget } from './http.ts';
import { reconcileBridgeClaims } from './bridge-discovery.ts';
import { reconcileWalletZero } from './wallet-zero.ts';
import { fetchCryptoPrices } from './prices.ts';
import type { PageRenderer } from './renderer.ts';
import type { SyncContext, SyncOutcome } from './types.ts';
import { lockedByLabel, storeWalletPrices, walletInstrument, type FetchedPrices } from './wallets.ts';

const DEBANK_PARSER_VERSION = 'debank-dom-v5';

interface DeBankPosition {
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

interface DeBankResult {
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

export async function fetchDeBank(address: string, config: { renderer: PageRenderer; fetchImpl?: typeof fetch; now?: () => Date }): Promise<DeBankResult> {
  const now = config.now ?? (() => new Date());
  const startedAt = now();
  const result = emptyDeBank(address, startedAt.toISOString());
  if (!result.address) return { ...result, status: 'blocked', error_code: 'invalid_address', browser_ms_used: 0, quota_uncertain: false };
  const url = `https://debank.com/profile/${result.address}`;
  const rendered = await config.renderer.render(url, { transport: config.fetchImpl, now });
  // Only a metered browser leaves doubt about what an attempt cost when it did not report it.
  const usage = { browser_ms_used: rendered.browserMs, quota_uncertain: config.renderer.dailyLimitSeconds !== null && rendered.browserMs === null, duration_ms: Math.max(0, now().getTime() - startedAt.getTime()) };
  if ('error' in rendered) {
    const status = ({ rate_limited: 'quota_exceeded', timeout: 'timeout', blocked: 'blocked', invalid: result.status } as const)[rendered.error.kind];
    return { ...result, ...usage, status, error_code: rendered.error.code, retry_after: rendered.retryAfter ?? null };
  }
  if (rendered.finalUrl && rendered.finalUrl !== url && rendered.finalUrl !== `${url}/`) return { ...result, ...usage, status: 'blocked', error_code: 'source_redirect' };
  return { ...parseDeBank(rendered.html, result.address, now().toISOString()), ...usage };
}

/**
 * Reads a DeBank wallet in the server's browser and records what it holds: amounts and DeBank's values from the page,
 * then market prices for the tokens, checked against DeBank's own value of each holding.
 */
export async function refreshDeBankWallet(account: Account, context: SyncContext): Promise<SyncOutcome> {
  const { state, rpc, config: { renderer }, transport, errors, lease } = context;
  const problem = (code: string) => errors.push({ source: 'debank', accountId: account.id, code });
  if (!renderer) { problem('source_unverified'); return {}; }
  if (context.outsideSyncLimit.has(account.id)) { problem('wallet_limit'); return { deferred: { keepTurn: false } }; }
  const attempt = await rpc<{ status: string; attemptId: string; nextAvailableAt?: string; reason?: string }>('reserve_browser_attempt', { p_run_id: lease.runId, p_lease_token: lease.leaseToken, p_account_id: account.id, p_daily_limit_seconds: renderer.dailyLimitSeconds });
  if (attempt.status !== 'acquired') {
    errors.push({ source: 'debank', accountId: account.id, code: attempt.reason ?? 'quota_deferred', retryAfter: attempt.nextAvailableAt });
    // A wallet held back by a browser allowance keeps its turn; one held back by its own schedule or pause does not.
    return { deferred: { nextAvailableAt: attempt.nextAvailableAt, keepTurn: attempt.reason !== 'frequency' } };
  }
  const result = await fetchDeBank(account.address!, { renderer, fetchImpl: transport });
  const valid = (result.status === 'ok' || result.status === 'partial') && result.total_usd !== null;
  await rpc('finish_browser_attempt', { p_attempt_id: attempt.attemptId, p_run_id: lease.runId, p_lease_token: lease.leaseToken, p_measured_seconds: result.browser_ms_used === null ? null : result.browser_ms_used / 1000, p_outcome: result.quota_uncertain ? 'unknown' : valid ? 'success' : 'error', p_error: result.error_code, p_retry_after: result.retry_after });
  const current = state.accounts.find((row) => row.id === account.id);
  if (result.error_code === 'zero_unverified' && current && canSyncWallet(current) && current.version === account.version) {
    const startVersion = current.version;
    const observations = await reconcileWalletZero(current, context);
    const bridge = await reconcileBridgeClaims(current, context, false);
    observations.push(...bridge.observations);
    const changed = !current.unverifiedZeroAt && current.observationId !== null && (state.positions.some(row =>
      row.accountId === current.id && row.source === 'debank' && !row.closed) || (current.totalValueUsd !== null && !new Decimal(current.totalValueUsd).isZero()) || observations.length > 0);
    if (changed) Object.assign(current, { unverifiedZeroAt: result.fetched_at, stale: true, detailComplete: false, version: startVersion + 1 });
    problem(bridge.observations.length ? 'bridge_payout_confirmed' : observations.some(row => row.onchainBalance) ? 'onchain_balances_confirmed' : observations.length ? 'onchain_zero_confirmed' : 'zero_unverified');
    return { observations, changed, scanTransfers:true };
  }
  const sourceTime = result.source_updated_at ? Date.parse(result.source_updated_at)
    : Date.parse(result.fetched_at) - (debankSourceAgeMs(result.source_age) ?? Infinity);
  const olderSource = valid && ((current?.totalObservedAt != null && sourceTime < Date.parse(current.totalObservedAt))
    || (current?.observationId && state.observations.some(row => row.accountId === account.id &&
      (row.onchainZero?.debankObservationId === current.observationId || row.onchainBalance?.debankObservationId === current.observationId || row.bridgeSettlement?.debankObservationId === current.observationId)
      && sourceTime <= Date.parse(row.observedAt))));
  if (!valid || olderSource || !current || !canSyncWallet(current) || current.version !== account.version) {
    problem(olderSource ? 'older_source_observation' : valid ? 'account_changed' : result.error_code ?? result.status);
    if (!current || !canSyncWallet(current) || current.version !== account.version) return {};
    if (current.unverifiedZeroAt) {
      const direct = await reconcileWalletZero(current, context);
      const bridge = await reconcileBridgeClaims(current, context, false);
      return { observations: [...direct, ...bridge.observations], scanTransfers: true };
    }
    return { scanTransfers: true };
  }
  // A new page can repeat a previously settled claim. Stage the page until its renewed entitlement has been checked.
  const paidClaimOnPage = result.positions.some(row => row.protocol === 'Unichain Bridge') &&
    state.observations.some(row => row.accountId === current.id && row.bridgeSettlement);
  const before = paidClaimOnPage ? { account: { ...current }, positions: state.positions.map(row => row.accountId === current.id ? { ...row } : row),
    observations: state.observations.length } : null;
  const { ownerId } = current;
  const accountVersion = current.version;
  const listed = new Set(result.positions.map(detail => stableUuid(`${ownerId}:${current.id}:${detail.source_id}`)));
  // Preserve the actual payout when a verified refresh already dropped a previously visible bridge row.
  const gone = await reconcileBridgeClaims(current, context, false, listed);
  const observation = newObservation({ id: crypto.randomUUID(), ownerId, accountId: account.id, source: 'debank', observedAt: result.fetched_at, fetchedAt: result.fetched_at, sourceAge: result.source_age, parserVersion: result.parser_version, totalValueUsd: result.total_usd, detailComplete: result.detail_complete, precision: result.precision ?? undefined, roundingErrorUsd: result.total_rounding_error_usd });
  const stale = debankObservationStale(observation, result.fetched_at);
  state.observations.push(observation);
  // Positions are valued by amount and market price; the DeBank total stays as the reference the remainder is measured against.
  Object.assign(current, { valuationMode: 'detailed', totalValueUsd: result.total_usd, totalObservedAt: result.source_updated_at, observationId: observation.id, detailComplete: result.detail_complete, stale, version: accountVersion + 1 });
  delete current.unverifiedZeroAt;
  const ids = new Set<string>();
  for (const detail of result.positions) {
    // The same row of the same wallet keeps its position, and with it its history, from one sync to the next.
    const id = stableUuid(`${ownerId}:${account.id}:${detail.source_id}`);
    ids.add(id);
    const index = state.positions.findIndex((position) => position.id === id);
    const value = new Decimal(detail.value_usd);
    const identified = detail.chain_id && (detail.contract_address || detail.native);
    const position = newPosition({ id, ownerId, accountId: account.id, name: identified || detail.protocol ? detail.name : 'Unidentified crypto position', assetType: 'crypto', kind: identified && !detail.protocol ? 'standard' : 'defi', direction: value.isNegative() ? 'liability' : 'asset', quantity: detail.quantity, valuationMode: 'manual_total', manualTotalValue: value.abs().toFixed(), chainId: detail.chain_id, protocol: detail.protocol, pool: detail.pool ?? null, observedAt: observation.observedAt, priceObservedAt: result.source_updated_at, observationId: observation.id, source: 'debank', stale, locked: Boolean(detail.protocol) && lockedByLabel(detail.pool), version: index < 0 ? 1 : state.positions[index].version + 1, iconUrl: detail.icon_url, protocolIconUrl: detail.protocol_icon_url });
    if (identified) position.privateInstrument = newInstrument({ id: detail.source_id, assetType: 'crypto', name: detail.name, symbol: detail.symbol ?? '', provider: 'DeBank', providerId: detail.source_id, chainId: detail.chain_id, contractAddress: detail.contract_address, native: detail.native, iconUrl: detail.icon_url });
    if (index < 0) state.positions.push(position); else state.positions[index] = position;
  }
  for (const position of state.positions) {
    if (position.accountId !== account.id || position.source !== 'debank' || ids.has(position.id) || gone.closed.has(position.id)) continue;
    // A position missing from the page is gone; whatever DeBank still counts without a row stays in the wallet remainder.
    if (!position.stale || !position.closed) Object.assign(position, { stale: true, closed: true, version: position.version + 1 });
  }
  const bridge = await reconcileBridgeClaims(current, context, true);
  if (bridge.discard && before) {
    Object.assign(current, before.account);
    state.positions = before.positions;
    state.observations.length = before.observations;
    problem('bridge_claim_unverified');
    return {};
  }
  // Amounts come from this sync; prices from the market, checked against DeBank's own value of each holding.
  const remaining = context.deadline - Date.now();
  const tokens = [...new Map(state.positions.filter(position => position.accountId === account.id && !position.closed && position.observationId === observation.id)
    .flatMap(position => { const instrument = walletInstrument(position, state.instruments); return instrument?.provider === 'defillama' ? [[instrument.id, instrument] as const] : []; })).values()];
  let prices: FetchedPrices = new Map();
  if (tokens.length && remaining > 3_000) {
    try { prices = await fetchCryptoPrices(tokens, withBudget(transport, Math.min(15_000, remaining))); }
    catch (error) { errors.push(sourceProblem('crypto', error, 'crypto_unavailable')); }
  }
  const priced = await storeWalletPrices(state, prices, { accountId: account.id, bump: false }, rpc);
  for (const mismatch of priced.mismatches) errors.push({ source: 'crypto', accountId: account.id, symbol: mismatch.symbol, code: 'price_mismatch' });
  // Rounding and folded dust are expected; only a breakdown that misses the total is worth reporting.
  if (result.reconciliation_warning) problem('details_incomplete');
  return { observations: [observation, ...gone.observations, ...bridge.observations], scanTransfers:true };
}
