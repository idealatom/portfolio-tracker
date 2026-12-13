import { accountsWithSameName, checksumAddress, isSynced, syncsByPosition, SYNC_SOURCES, Decimal, groupValuation, unitemizedRemainder, walletsOutsideSyncLimit } from '#lib/domain/index.ts';
import type { Account, Observation, PortfolioData, PortfolioValuation, Position, ValuationGroup, ValuedItem } from '#lib/domain/types.ts';
import { refreshProblemMessage, type RefreshProblem } from '#lib/shared/refresh-errors.ts';

export type RefreshState = { status: string; startedAt?: string; finishedAt?: string; errors?: RefreshProblem[]; accountErrors?: RefreshProblem[]; nextAvailableAt?: string } | null;
export type Tone = 'ok' | 'neutral' | 'warning';

/** Everything the accounts list and an account's card show about one account, worked out once so both say the same. */
export interface AccountRow {
  account: Account;
  value: ValuationGroup | undefined;
  /** The value the list shows; null reads as not valued. Archived accounts and syncs without a first balance have none. */
  shownValue: string | null;
  /** Percent of the positive account balances, as in the overview's account chart; null for debts, unknown and archived values. */
  share: number | null;
  positions: Position[];
  lastSync: Observation | undefined;
  /** When the balance was last observed: the newest position, the account total or the last sync. */
  updated: string | undefined;
  /** Whether a source checks this account's balances on its own. */
  syncs: boolean;
  /** Offer Sync in both the list and card only after the source is connected. */
  showSync: boolean;
  connectLabel: string | null;
  provider: string | null;
  /** A DeBank wallet beyond the server's sync slots. */
  withoutSlot: boolean;
  /** The source refused or failed the last attempt; scheduled waits are not problems. */
  problem: RefreshProblem | undefined;
  /** Price checks still open alongside the primary sync status. */
  otherPriceChecks: RefreshProblem[];
  /** The last attempt waits for a schedule, a cooldown or the daily allowance. */
  waiting: RefreshProblem | undefined;
  /** A refresh started too soon after the last one put this account's sync off. */
  putOff: boolean;
  /** When the next attempt can run, if the last one was put off. */
  retryAfter: string | null | undefined;
  /** The part of a synced total its positions do not account for. */
  unitemized: ValuedItem | null;
  sameNames: Account[];
  /** Synced too long ago, or a hand-checked balance not confirmed for a month (three for private investments). */
  overdue: boolean;
  /** The one status line of the list and the card's badge. */
  status: { label: string; tone: Tone; hint?: string };
  /** The colour of the balance dot: synced and fine, checked by hand, or worth a look. */
  tone: Tone;
}

const DAY = 86_400_000;
/** Codes that only say the attempt waits its turn; the balance is as fresh as the last sync says. */
const waits = new Set(['frequency', 'quota_deferred', 'daily_budget', 'executor_busy', 'provider_rate_limited', 'binance_cooldown', 'binance_rate_limited', 'ownit_cooldown', 'ownit_rate_limited']);
const problemLabels: Record<string, string> = { price_mismatch: 'Price mismatch', market_price_mismatch: 'Price mismatch', details_incomplete: 'Partial breakdown', ownit_price_missing: 'Price missing', ownit_auth: 'Reconnect OwnIt', ownit_not_configured: 'Connect OwnIt' };

const newest = (values: (string | null | undefined)[]) => values.filter((value): value is string => !!value).sort((a, b) => Date.parse(b) - Date.parse(a))[0];

export function describeAccounts(data: PortfolioData, valuation: PortfolioValuation, options: { refresh: RefreshState; walletLimit: number | null; syncing: string | null; now?: number }): AccountRow[] {
  const { refresh, syncing, now = Date.now() } = options;
  const values = new Map(groupValuation(valuation, 'account').map(group => [group.key, group]));
  const outsideSyncLimit = walletsOutsideSyncLimit(data.accounts, options.walletLimit);
  const rows = data.accounts.map((account): AccountRow => {
    const value = values.get(account.id);
    const positions = data.positions.filter(position => position.accountId === account.id && !position.closed);
    const observations = data.observations.filter(item => item.accountId === account.id).sort((a, b) => Date.parse(b.fetchedAt) - Date.parse(a.fetchedAt));
    // A DeBank sync records the wallet as a whole; a Bitcoin sync records each address it scanned.
    const lastSync = account.source === 'manual' ? undefined : observations.find(item => item.source === account.source && (account.source !== 'debank' || !item.positionId));
    // A wallet with nothing left in it was still observed at its last sync.
    const updated = account.valuationMode === 'account_total' ? observations.find(item => item.source === account.source && !item.positionId)?.observedAt ?? account.totalObservedAt ?? undefined
      : newest(positions.map(position => position.observedAt)) ?? lastSync?.observedAt;
    const countsOnSync = syncsByPosition(account);
    const shownValue = account.archived || (countsOnSync && value?.missingCount) ? null : value?.valueUsd ?? (countsOnSync && account.totalObservedAt ? '0' : null);

    // A balance observation from the same run must not hide its price errors.
    const syncedSince = lastSync && refresh?.finishedAt && Date.parse(lastSync.observedAt) > Date.parse(refresh.finishedAt);
    const isPriceCheck = (error: RefreshProblem) => error.code === 'price_mismatch' || error.code === 'market_price_mismatch';
    const current = syncedSince ? [] : refresh?.errors?.filter(error => error.accountId === account.id) ?? [];
    const currentError = current.find(error => !isPriceCheck(error)) ?? current[0];
    const outstanding = refresh?.accountErrors?.filter(error => error.accountId === account.id) ?? [];
    const lastError = currentError && !isPriceCheck(currentError) ? currentError : outstanding.find(error => !isPriceCheck(error)) ?? currentError ?? outstanding[0];
    const sourceError = lastError?.code === 'wallet_limit' ? undefined : lastError;
    const withoutSlot = outsideSyncLimit.has(account.id);
    // A refresh started less than a minute after the last one puts off every sync it would have run.
    const putOff = !withoutSlot && refresh?.status === 'deferred' && ((!!currentError && currentError.code !== 'wallet_limit') || !refresh.errors?.length);
    const syncs = isSynced(account) && !account.archived;
    const problem = syncs && sourceError && !waits.has(sourceError.code) ? sourceError : undefined;
    const connectLabel = syncs && account.source === 'ownit'
      ? !account.ownitId ? 'Connect OwnIt' : ['ownit_auth', 'ownit_not_configured'].includes(problem?.code ?? '') ? 'Reconnect OwnIt' : null
      : null;
    const otherPriceChecks = outstanding.filter(error => isPriceCheck(error)
      && (withoutSlot || error.code !== problem?.code || error.symbol !== problem.symbol));
    const waiting = syncs && sourceError && waits.has(sourceError.code) ? sourceError : undefined;
    const retryAfter = withoutSlot ? null : putOff && !currentError ? refresh?.nextAvailableAt : sourceError?.retryAfter;
    const provider = isSynced(account) ? SYNC_SOURCES[account.source].provider : null;
    // A total entered by hand needs no breakdown; a synced total that its rows miss does.
    const unitemized = account.source === 'manual' ? null : unitemizedRemainder(valuation, account.id);
    const privateOnly = positions.length > 0 && positions.every(position => position.assetType === 'private');
    const overdue = !account.archived && !!updated && (account.source === 'manual'
      ? now - Date.parse(updated) > (privateOnly ? 90 : 30) * DAY
      : syncs && (account.stale || now - Date.parse(updated) > 2 * DAY));
    const unvalued = shownValue !== null && !account.archived ? value?.missingCount ?? 0 : 0;

    let status: AccountRow['status'];
    if (account.archived) status = { label: 'Archived', tone: 'neutral' };
    else if (syncing === account.id) status = { label: 'Syncing…', tone: 'neutral' };
    else if (connectLabel) status = { label: connectLabel, tone: 'warning', hint: problem ? refreshProblemMessage(problem) : 'Sign in by email to start syncing. Your previous positions are still counted.' };
    else if (withoutSlot) status = { label: 'No sync slot', tone: 'warning', hint: refreshProblemMessage({ source: 'debank', code: 'wallet_limit' }) };
    // A sync put off just now says so first; a problem from its last attempt still colours it.
    else if (putOff && syncs) status = { label: 'Sync deferred', tone: problem ? 'warning' : 'neutral', hint: problem ? refreshProblemMessage(problem) : 'Prices were refreshed less than a minute ago.' };
    else if (problem?.source === 'ownit' && problem.symbol) status = { label: 'Quote unavailable', tone: 'warning', hint: refreshProblemMessage(problem) };
    else if (problem) status = { label: problemLabels[problem.code] ?? 'Sync failed', tone: 'warning', hint: refreshProblemMessage(problem) };
    else if (syncs && !lastSync) status = { label: 'Awaiting first sync', tone: 'warning' };
    else if (countsOnSync && value?.missingCount) status = { label: 'Price missing', tone: 'warning', hint: 'One or more positions have no current price.' };
    else if (unitemized) status = { label: 'Partial breakdown', tone: 'warning', hint: 'Part of the synced total is not broken down into positions.' };
    else if (unvalued) status = { label: `${unvalued} unvalued`, tone: 'warning', hint: `${unvalued === 1 ? 'One position has' : `${unvalued} positions have`} no value yet, so the account total leaves ${unvalued === 1 ? 'it' : 'them'} out.` };
    else if (overdue) status = { label: account.source === 'manual' ? 'Check balance' : 'Sync overdue', tone: 'warning', hint: account.source === 'manual' ? `Balance not confirmed for over ${privateOnly ? 3 : 1} month${privateOnly ? 's' : ''}.` : 'The last successful sync is more than two days old.' };
    else status = syncs ? { label: 'Last sync successful', tone: 'ok' } : { label: '', tone: 'neutral' };
    const tone: Tone = status.tone === 'warning' ? 'warning' : syncs ? 'ok' : 'neutral';
    return { account, value, shownValue, share: null, positions, lastSync, updated, syncs, showSync: syncs && !connectLabel, connectLabel, provider, withoutSlot, problem, otherPriceChecks, waiting, putOff: putOff && syncs, retryAfter, unitemized, sameNames: accountsWithSameName(account, data.accounts), overdue, status, tone };
  });
  // Shares compare the positive balances of current accounts, so a debt neither counts nor gets a share.
  const total = rows.reduce((sum, row) => row.shownValue === null ? sum : sum.plus(Decimal.max(0, row.shownValue)), new Decimal(0));
  for (const row of rows) {
    if (row.shownValue !== null && total.gt(0) && new Decimal(row.shownValue).gte(0)) row.share = new Decimal(row.shownValue).div(total).times(100).toNumber();
  }
  return rows;
}

/** What identifies a wallet on its chain: an EVM address or a Bitcoin account public key, in full and shortened for lists. */
export function accountKey(account: Account): { label: 'Address' | 'Public key'; full: string; short: string; href: string | null } | null {
  if (account.kind === 'evm' && account.address) {
    const full = checksumAddress(account.address);
    return { label: 'Address', full, short: `${full.slice(0, 6)}…${full.slice(-4)}`, href: `https://debank.com/profile/${account.address}` };
  }
  if (account.kind === 'bitcoin' && account.bitcoinXpub) {
    const full = account.bitcoinXpub;
    return { label: 'Public key', full, short: `${full.slice(0, 8)}…${full.slice(-6)}`, href: null };
  }
  return null;
}

/** A share as the overview's charts write it: one decimal, and "<0.1%" rather than a misleading zero. */
export function formatShare(share: number) {
  return `${share > 0 && share < 0.1 ? '<0.1' : share.toFixed(1)}%`;
}
