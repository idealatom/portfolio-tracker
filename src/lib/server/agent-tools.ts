import { jurisdictionKey, normalizeJurisdiction, UNSPECIFIED } from '../domain/jurisdictions.ts';
import { BITCOIN_FORMATS } from '../domain/bitcoin.ts';
import { ACCOUNT_KINDS, PRICE_REMINDERS } from '../domain/types.ts';
import { chainById, popularCoins } from '../catalog.ts';
import { accountsWithSameName, BITCOIN_WALLET_LIMIT, isSynced, syncsByPosition, SYNC_SOURCE_IDS, SYNC_SOURCES, compareSnapshots, csvColumns, centsDecimal, CURRENCY_FORMATS, Decimal, DEFAULT_NUMBER_STYLE, detailDecimal, evaluatePortfolio, evaluatePosition, groupValuation, holdingAvailability, isDecimal, isIsoDate, isUuid, newInstrument, newPosition, normalizeAddress, NUMBER_FORMATS, optionalCsvColumns, checkDates, pricingChanged, validatePosition } from '../domain/index.ts';
import type { Account, Instrument, PortfolioData, Position, Snapshot, ValuationGroup, ValuationMode, ValuedItem } from '../domain/types.ts';
import { RequestError } from '../shared/operations.ts';
import { refreshStatusMessage } from '../shared/refresh-errors.ts';
import type { McpTool } from './mcp.ts';

/**
 * Portfolio tools for a user's own AI agent. Every change goes through the same server actions as the web app, so
 * validation, snapshots and optimistic versioning are identical; these tools only translate between an agent's
 * patch-style arguments and the app's full records.
 */

export type AgentAccess = 'read' | 'write';

export interface AgentBackend {
  /** The owner's portfolio. Snapshot history is included only for the given range. */
  portfolio(history?: { from: string | null; to: string | null }): Promise<{ state: PortfolioData; version: number }>;
  /** Runs one portfolio API action as the owner and returns its response body. */
  call(input: Record<string, unknown>): Promise<any>;
}

/** Why a read-only token cannot change the portfolio; such a token neither lists nor runs the tools that would. */
export const READ_ONLY_TOKEN = 'This access token is read-only. Create a token with edit access in Settings → AI agents.';
const POSITION_TYPES = ['cash', 'deposit', 'stock', 'fund', 'crypto', 'defi', 'private', 'other'] as const;
type PositionType = typeof POSITION_TYPES[number];

export const AGENT_INSTRUCTIONS = `Portfolio tracker. The user's accounts (banks, brokers, exchanges, EVM and Bitcoin wallets, other) hold positions: cash, bank deposits, stocks, funds, crypto, DeFi, private investments and other assets. Values are converted to USD.
- Start with get_portfolio: it lists every account and position with its id and current USD value.
- Amounts are decimal strings such as "1234.56": money values in cents, other amounts to at most eight decimals (eight significant digits below 1). Dates are ISO 8601. Fields without a value are left out; valueUsd null means the value is unknown.
- To change a balance, call save_position with the position id and only the fields that change, such as quantity.
- Cash and deposits are valued at the shared exchange rate: give quantity and currency.
- To add a listed stock or ETF, find its ticker with find_instruments and pass it as symbol; its price then updates automatically. Crypto is priced by hand (unitPrice) unless find_instruments returns an instrumentId with marketPrice true.
- If a balance is still correct, confirm_positions records that it was checked now.
- Accounts keep their balances by hand (sync: "manual") or with the one sync their type can use: DeBank for EVM wallets (when the server has a browser for it), a Bitcoin scan for Bitcoin wallets, Binance for exchanges. Turning an account manual hands its synced positions over to be edited by hand; turning a sync on closes the positions kept by hand. An address or key never changes. Some servers limit how many DeBank wallets sync at once, and save_account says so when the limit is reached; switch a wallet to manual to free its slot.
- A portfolio holds up to ${BITCOIN_WALLET_LIMIT} active Bitcoin wallets; archived wallets do not count.
- close_position and archive_account remove items from the current portfolio; history keeps them and an archived account can be restored. delete_account removes an account and its positions for good. Pass the portfolio version the user reviewed as expectedVersion and ask again if that version changes. Ask the user before closing, archiving, deleting or importing.`;

const fail = (message: string, code = 'INVALID_REQUEST', status = 400): never => { throw new RequestError(code, message, status); };

const money = (value: string | null | undefined) => value == null ? null : centsDecimal(value);
const percent = (value: string | null | undefined) => value == null ? null : new Decimal(value).toDecimalPlaces(2).toFixed();
const amount = <T extends string | null | undefined>(value: T) => value == null ? value : detailDecimal(value);

function text(args: Record<string, unknown>, field: string, max = 200): string | undefined {
  const value = args[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length > max) fail(`${field} must be text of up to ${max} characters.`);
  return value as string;
}

function optionalText(args: Record<string, unknown>, field: string, max = 200): string | null | undefined {
  return args[field] === null ? null : text(args, field, max);
}

function id(args: Record<string, unknown>, field: string): string | undefined {
  const value = args[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !isUuid(value)) fail(`${field} must be an id from get_portfolio.`);
  return value as string;
}

function choice<T extends string>(args: Record<string, unknown>, field: string, options: readonly T[]): T | undefined {
  const value = args[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !options.includes(value as T)) fail(`${field} must be one of: ${options.join(', ')}.`);
  return value as T;
}

function flag(args: Record<string, unknown>, field: string): boolean | undefined {
  const value = args[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') fail(`${field} must be true or false.`);
  return value as boolean;
}

/** Accepts a decimal string or a JSON number and returns the app's exact decimal string. */
function decimal(args: Record<string, unknown>, field: string, signed = false): string | null | undefined {
  const value = args[field];
  if (value === undefined || value === null) return value;
  let result = '';
  if (typeof value === 'number' && Number.isFinite(value)) result = new Decimal(value).toFixed();
  else if (typeof value === 'string') result = value.trim();
  if (!isDecimal(result, signed)) fail(`${field} must be a ${signed ? '' : 'nonnegative '}decimal number such as "1234.56".`);
  return result;
}

/** An instant no later than now: an ISO date-time with an offset, or a calendar day read as noon UTC. */
function pastInstant(args: Record<string, unknown>, field: string, now: string): string | undefined {
  const value = args[field];
  if (value === undefined) return undefined;
  const instant = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00:00.000Z` : value;
  if (!isIsoDate(instant)) fail(`${field} must be a date (YYYY-MM-DD) or an ISO date-time with a time zone.`);
  const time = Date.parse(instant as string);
  if (time > Date.parse(now)) fail(`${field} cannot be in the future.`);
  return new Date(time).toISOString();
}

function rangeInstant(value: unknown, field: string, end = false): string | undefined {
  if (value === undefined) return undefined;
  const instant = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T${end ? '23:59:59.999' : '00:00:00.000'}Z` : value;
  if (!isIsoDate(instant)) fail(`${field} must be a date (YYYY-MM-DD) or an ISO date-time with a time zone.`);
  return new Date(instant as string).toISOString();
}

function positionType(position: Pick<Position, 'kind' | 'assetType'>): PositionType {
  return position.kind === 'bank_deposit' ? 'deposit' : position.kind === 'defi' ? 'defi' : position.assetType === 'equity' ? 'stock' : position.assetType;
}

function typeFields(type: PositionType): Pick<Position, 'assetType' | 'kind'> {
  if (type === 'deposit') return { assetType: 'cash', kind: 'bank_deposit' };
  if (type === 'defi') return { assetType: 'crypto', kind: 'defi' };
  return { assetType: type === 'stock' ? 'equity' : type, kind: 'standard' };
}

function instrumentOf(position: Position, data: PortfolioData): Instrument | undefined {
  return data.instruments.find(item => item.id === position.instrumentId) ?? position.privateInstrument;
}

const marketPriced = (instrument: Instrument | undefined) => !!instrument?.provider && !!instrument.providerId;
/** Leaves out fields without a value to keep replies short; an unknown USD value stays visible as null. */
const compact = <T extends Record<string, unknown>>(value: T): T => Object.fromEntries(Object.entries(value).filter(([key, field]) => field !== undefined && (field !== null || key === 'valueUsd'))) as T;

function describeInstrument(position: Position, data: PortfolioData) {
  const instrument = instrumentOf(position, data);
  if (!instrument) return null;
  return compact({
    instrumentId: position.instrumentId, symbol: instrument.symbol || null, name: instrument.name, exchange: instrument.exchange,
    coin: instrument.provider === 'coingecko' ? instrument.providerId : null, chain: chainById(instrument.chainId)?.name ?? instrument.chainId,
    chainId: instrument.chainId, contractAddress: instrument.contractAddress, native: instrument.native, marketPrice: !!position.instrumentId && marketPriced(instrument)
  });
}

/** The jurisdiction that applies, own, inherited or by default; null when none does. */
function effectiveJurisdiction(position: Position | undefined, account: Account | undefined) {
  const key = jurisdictionKey(position, account);
  return key === UNSPECIFIED ? null : key;
}

/** Sets or clears `jurisdiction` from the argument of that name: null or an empty string clears it, absent leaves it. */
function applyJurisdiction(args: Record<string, unknown>, record: { jurisdiction?: string }) {
  const value = optionalText(args, 'jurisdiction', 32);
  if (value === undefined) return;
  if (value?.trim()) record.jurisdiction = normalizeJurisdiction(value);
  else delete record.jurisdiction;
}

function describePosition(position: Position, data: PortfolioData, item: ValuedItem | undefined, now: string) {
  const account = data.accounts.find(row => row.id === position.accountId);
  const availability = item?.availability ?? holdingAvailability(position, now);
  const investment = position.entryPrice !== undefined ? evaluatePosition(position, data.instruments, data.quotes, now).investment : undefined;
  return compact({
    id: position.id, accountId: position.accountId, account: account?.name ?? null, name: position.name, type: positionType(position),
    direction: position.direction, quantity: amount(position.quantity), currency: position.currency, valuation: position.valuationMode,
    unitPrice: amount(position.valuationMode === 'manual_price' ? position.manualUnitPrice : item?.unitPrice ?? null),
    totalValue: amount(position.manualTotalValue), valueUsd: position.closed ? '0.00' : money(item?.valueUsd), priceSource: item?.priceKind ?? null,
    priceObservedAt: item?.priceObservedAt ?? position.priceObservedAt, checkedAt: position.observedAt, stale: item?.stale ?? position.stale,
    locked: availability === 'unknown' ? null : availability === 'locked', unlockDate: position.unlockAt?.slice(0, 10) ?? null, instrument: describeInstrument(position, data),
    ...(position.entryPrice !== undefined ? { entryPrice: amount(position.entryPrice), feePercent: position.feePercent ?? null, feeAmount: position.feeAmount, profitFeePercent: position.profitFeePercent ?? null,
      investment: investment && { invested: money(investment.invested), netValue: money(investment.netValue), profit: money(investment.profit), roiPercent: percent(investment.roiPercent), currency: item?.currency ?? position.currency } } : {}),
    protocol: position.protocol, chainId: position.kind === 'defi' ? position.chainId : undefined, note: position.note || null,
    jurisdiction: position.jurisdiction ?? null, effectiveJurisdiction: effectiveJurisdiction(position, account),
    withdrawalRestriction: position.withdrawalRestriction || null, priceReminder: position.priceReminder, websiteUrl: position.websiteUrl ?? null,
    synced: position.source !== 'manual', closed: position.closed, version: position.version
  });
}

function describeAccount(account: Account, data: PortfolioData, value: ValuationGroup | undefined) {
  const possibleDuplicates = accountsWithSameName(account, data.accounts).map(({ id, name, archived }) => ({ id, name, archived }));
  const unknownValue = syncsByPosition(account) && value?.missingCount;
  return compact({
    id: account.id, name: account.name, kind: account.kind, jurisdiction: account.jurisdiction ?? null, effectiveJurisdiction: effectiveJurisdiction(undefined, account), address: account.address, websiteUrl: account.websiteUrl ?? null,
    sync: account.source,
    ...(isSynced(account) ? { lastSyncedAt: account.totalObservedAt } : {}),
    ...(possibleDuplicates.length ? { possibleDuplicates } : {}),
    valuation: account.valuationMode, valueUsd: account.archived || unknownValue ? null : money(value?.valueUsd ?? (account.source === 'bitcoin' ? null : '0')),
    ...(account.kind === 'bitcoin' ? {
      bitcoinScanMode: account.bitcoinScanMode,
      bitcoinFormats: data.observations.find(row => row.id === account.observationId)?.bitcoinFormats
    } : {}),
    ...(account.valuationMode === 'account_total' || account.source === 'debank' ? { reportedTotalUsd: money(account.totalValueUsd), reportedAt: account.totalObservedAt } : {}),
    openPositions: data.positions.filter(position => position.accountId === account.id && !position.closed).length,
    stale: account.stale, archived: account.archived, version: account.version
  });
}

function summary(data: PortfolioData, now: string) {
  const valuation = evaluatePortfolio(data, now);
  return { valuation, total: { valueUsd: money(valuation.valueUsd), assetsUsd: money(valuation.assetsUsd), liabilitiesUsd: money(valuation.liabilitiesUsd), quality: valuation.quality, valuedItems: valuation.valuedCount, items: valuation.totalCount } };
}

const positionKey = (position: Position) => JSON.stringify([position.instrumentId, position.privateInstrument?.provider, position.privateInstrument?.providerId, position.privateInstrument?.symbol,
  position.privateInstrument?.exchange, position.privateInstrument?.contractAddress, position.privateInstrument?.native, position.privateInstrument?.quoteUnitFactor, position.chainId]);
const valueKey = (position: Position) => JSON.stringify([position.quantity, position.manualUnitPrice, position.manualTotalValue, position.currency, position.valuationMode, position.assetType,
  position.direction, position.valuationMode === 'market' && !position.instrumentId ? position.entryPrice ?? null : null, positionKey(position)]);
const agentFields: Record<string, string> = { manualUnitPrice: 'unitPrice', manualTotalValue: 'totalValue', valuationMode: 'valuation', instrumentId: 'instrument', privateInstrument: 'instrument', unlockAt: 'unlockDate', accountId: 'accountId' };

/**
 * Applies an agent's patch to a position, or creates one, following the web form's rules: the cash defaults, the
 * valuation fields each mode allows, and when the balance and price count as newly checked.
 */
export async function buildPosition(args: Record<string, unknown>, data: PortfolioData, now: string, loadStock: (symbol: string) => Promise<Instrument>): Promise<Position> {
  const positionId = id(args, 'id');
  const existing = positionId ? data.positions.find(row => row.id === positionId) : undefined;
  if (positionId && !existing) fail('Position not found. Use an id from get_portfolio.', 'NOT_FOUND', 404);
  if (existing?.closed) fail('This position is closed. Create a new position instead.');
  if (existing && existing.source !== 'manual') {
    const provider = SYNC_SOURCES[existing.source].provider;
    fail(`This position is synced from ${provider} and cannot be edited.`);
  }
  const type = choice(args, 'type', POSITION_TYPES) ?? (existing ? positionType(existing) : fail('type is required to create a position.'));
  const next: Position = existing ? structuredClone(existing) : newPosition({ id: crypto.randomUUID(), ownerId: '', accountId: '', name: '', observedAt: now, version: 0 });
  next.iconUrl = undefined;
  Object.assign(next, typeFields(type));
  const typeChanged = !!existing && type !== positionType(existing);
  next.accountId = id(args, 'accountId') ?? next.accountId;
  if (!next.accountId) fail('accountId is required to create a position.');
  const account = data.accounts.find(row => row.id === next.accountId && !row.archived);
  if (!account) fail('Choose an active account from get_portfolio.', 'INVALID_ACCOUNT', 422);
  if (syncsByPosition(account!)) fail('This account’s positions come from balance sync.');
  if (account!.source !== 'manual') fail('This account is synced from DeBank. To add or edit its positions, first switch it to manual with save_account and sync: "manual".');
  next.ownerId = account!.ownerId;

  const name = text(args, 'name');
  const currency = text(args, 'currency', 3)?.toUpperCase();
  const previousInstrument = existing && instrumentOf(existing, data);
  const symbol = text(args, 'symbol', 64)?.trim();
  const exchange = text(args, 'exchange', 64)?.trim();
  const coin = text(args, 'coin', 120)?.trim();
  const instrumentId = text(args, 'instrumentId', 200);
  const chainId = optionalText(args, 'chainId', 12);
  const contractAddress = text(args, 'contractAddress', 42)?.trim();
  const native = flag(args, 'native');
  const cash = next.assetType === 'cash';
  const identityGiven = [symbol, exchange, coin, instrumentId, contractAddress, native].some(value => value !== undefined) || (type === 'crypto' && chainId !== undefined);
  let fallbackName = '';
  if (cash || type === 'defi' || type === 'private' || type === 'other') {
    if (identityGiven && type !== 'defi') fail(`A ${type} position has no ticker or coin; describe it with name instead.`);
    next.instrumentId = null; next.privateInstrument = undefined;
    if (type !== 'defi') next.chainId = null;
    if (type === 'defi' && chainId !== undefined) {
      if (chainId !== null && !chainById(chainId)) fail('chainId must be a supported EVM chain id, such as "1" for Ethereum.');
      next.chainId = chainId;
    }
  } else if (identityGiven || typeChanged || !existing) {
    next.instrumentId = null;
    const privateId = next.privateInstrument?.id ?? crypto.randomUUID();
    next.privateInstrument = undefined;
    next.chainId = null;
    const base = { id: privateId, assetType: next.assetType };
    if (instrumentId !== undefined) {
      const shared = data.instruments.find(item => item.id === instrumentId && (type === 'crypto' ? item.assetType === 'crypto' : ['equity', 'fund'].includes(item.assetType)));
      if (!shared) fail('Unknown instrumentId. Use one returned by find_instruments.');
      next.instrumentId = shared!.id; next.assetType = shared!.assetType; next.chainId = shared!.chainId;
      fallbackName = shared!.name;
    } else if (type === 'stock' || type === 'fund') {
      if (symbol && !exchange) {
        const listed = await loadStock(symbol);
        if (!data.instruments.some(item => item.id === listed.id)) data.instruments.push(listed);
        next.instrumentId = listed.id; next.assetType = listed.assetType;
        fallbackName = listed.name;
        if (currency === undefined && args.entryPrice === undefined) next.currency = listed.currency;
      } else if (symbol && exchange) {
        next.privateInstrument = newInstrument({ ...base, name: name?.trim() || symbol, symbol, currency: currency ?? next.currency, exchange: exchange.toUpperCase() });
        fallbackName = symbol;
      } else if (exchange) fail('exchange needs a symbol too.');
      else if (args.entryPrice === undefined || args.entryPrice === null) fail('Give a ticker symbol from find_instruments, or symbol plus exchange for an unlisted security.');
    } else {
      const known = coin ? popularCoins.find(item => item.id === coin) : undefined;
      if (coin) {
        if (!/^[a-z0-9-]+$/.test(coin)) fail('coin must be a CoinGecko coin id such as "bitcoin".');
        next.privateInstrument = newInstrument({ ...base, name: name?.trim() || known?.name || coin, symbol: symbol ?? known?.symbol ?? '', provider: 'coingecko', providerId: coin });
        fallbackName = known?.name ?? coin;
      } else if (chainId && (contractAddress || native)) {
        if (!chainById(chainId)) fail('chainId must be a supported EVM chain id, such as "1" for Ethereum.');
        let contract: string | null = null;
        if (contractAddress) { try { contract = normalizeAddress(contractAddress); } catch (error) { fail((error as Error).message); } }
        const shared = data.instruments.find(item => item.id === `defillama:${chainId}:${native ? 'native' : contract}`);
        if (shared) { next.instrumentId = shared.id; fallbackName = shared.name; }
        else {
          next.privateInstrument = newInstrument({ ...base, name: name?.trim() || symbol || 'Token', symbol: symbol ?? '', chainId, contractAddress: native ? null : contract, native: !!native });
          fallbackName = symbol ?? '';
        }
        next.chainId = chainId;
      } else fail('Identify the coin: instrumentId from find_instruments, coin (a CoinGecko id), or chainId with contractAddress or native.');
    }
  }
  if (name !== undefined) next.name = name.trim();
  else if (!next.name || (previousInstrument && next.name === previousInstrument.name && fallbackName)) next.name = fallbackName;
  if (currency !== undefined) next.currency = currency;
  if (!next.name) next.name = cash ? `${next.currency} ${next.kind === 'bank_deposit' ? 'deposit' : 'cash'}` : fail('name is required for this position.');
  if (next.privateInstrument) next.privateInstrument = { ...next.privateInstrument, name: next.name, currency: next.currency };
  next.direction = choice(args, 'direction', ['asset', 'liability'] as const) ?? next.direction;

  const quantity = decimal(args, 'quantity');
  const unitPrice = decimal(args, 'unitPrice');
  const totalValue = decimal(args, 'totalValue', next.kind === 'defi' && next.direction === 'asset');
  if (quantity !== undefined) next.quantity = quantity;
  if (unitPrice !== undefined) next.manualUnitPrice = unitPrice;
  if (totalValue !== undefined) next.manualTotalValue = totalValue;
  for (const field of ['entryPrice', 'feePercent', 'feeAmount', 'profitFeePercent'] as const) {
    const value = decimal(args, field);
    if (value === null) delete next[field];
    else if (value !== undefined) next[field] = value;
  }
  const instrument = instrumentOf(next, data);
  let mode = choice(args, 'valuation', ['market', 'manual_price', 'manual_total', 'fx'] as const);
  if (cash) {
    if (mode && mode !== 'fx') fail('Cash and deposits are valued at the shared exchange rate: give quantity and currency only.');
    if (unitPrice != null || totalValue != null) fail('Cash and deposits take a quantity, not unitPrice or totalValue.');
    mode = 'fx';
  } else if (!mode) {
    const reset = !existing || typeChanged || identityGiven || existing.valuationMode === 'fx';
    mode = totalValue != null ? 'manual_total' : unitPrice != null ? 'manual_price'
      : !reset ? existing!.valuationMode : next.instrumentId && marketPriced(instrument) ? 'market' : type === 'defi' || type === 'private' ? 'manual_total' : 'manual_price';
  }
  if (mode === 'fx' && !cash) fail('valuation "fx" is only for cash and deposits.');
  if (mode === 'manual_total' && quantity != null && next.entryPrice === undefined) fail('A position valued by totalValue has no quantity. Give unitPrice to value it per unit, or omit quantity.');
  next.valuationMode = mode as ValuationMode;
  if (mode !== 'manual_price') next.manualUnitPrice = null;
  if (mode !== 'manual_total') next.manualTotalValue = null;
  if (mode === 'manual_total' && next.entryPrice === undefined) next.quantity = null;

  const locked = flag(args, 'locked');
  const unlockDate = args.unlockDate;
  if (unlockDate !== undefined) {
    if (unlockDate === null) next.unlockAt = null;
    else if (typeof unlockDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(unlockDate) || !isIsoDate(`${unlockDate}T00:00:00Z`)) fail('unlockDate must be a date (YYYY-MM-DD) or null.');
    else { next.unlockAt = `${unlockDate}T00:00:00.000Z`; next.locked = true; }
  }
  if (locked === false) { next.locked = false; next.unlockAt = null; }
  else if (locked === true) next.locked = true;
  else if (next.locked === undefined) next.locked = next.unlockAt !== null;

  const note = optionalText(args, 'note', 4000);
  if (note !== undefined) next.note = note ?? '';
  const restriction = optionalText(args, 'withdrawalRestriction', 4000);
  if (restriction !== undefined) next.withdrawalRestriction = restriction ?? '';
  const protocol = optionalText(args, 'protocol', 200);
  if (protocol !== undefined) next.protocol = protocol?.trim() || null;
  const reminder = args.priceReminder === null ? null : choice(args, 'priceReminder', PRICE_REMINDERS);
  if (reminder === null) delete next.priceReminder;
  else if (reminder) next.priceReminder = reminder;
  applyJurisdiction(args, next);
  const website = optionalText(args, 'websiteUrl', 2000);
  if (website !== undefined) next.websiteUrl = website?.trim() || null;
  if (cash) next.websiteUrl = null;

  // A patch that leaves the value alone keeps when it was last checked, unless the agent says when it checked it.
  const asOf = pastInstant(args, 'asOf', now);
  Object.assign(next, checkDates(existing, {
    unchanged: !!existing && valueKey(next) === valueKey(existing) && asOf === undefined,
    pricingChanged: pricingChanged(next, existing, !!existing && positionKey(next) !== positionKey(existing)),
    checkedAt: asOf ?? now
  }));

  const issues = validatePosition(next, data.instruments);
  if (issues.length) fail(issues.map(issue => `${agentFields[issue.path] ?? issue.path}: ${issue.message}`).join('; '), 'INVALID_DATA', 422);
  return next;
}

/** Builds an account from an agent's patch, following the web form's defaults. */
export function buildAccount(args: Record<string, unknown>, data: PortfolioData, now: string): Account {
  const accountId = id(args, 'id');
  const existing = accountId ? data.accounts.find(row => row.id === accountId) : undefined;
  if (accountId && !existing) fail('Account not found. Use an id from get_portfolio.', 'NOT_FOUND', 404);
  if (existing?.archived) fail('This account is archived. Restore it with archive_account and restore: true first.');
  const next: Account = existing ? { ...existing } : {
    id: crypto.randomUUID(), ownerId: '', name: '', kind: 'bank', address: null, valuationMode: 'detailed', source: 'manual',
    totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: false, stale: false, archived: false, version: 0
  };
  const kind = choice(args, 'kind', ACCOUNT_KINDS);
  const address = optionalText(args, 'address', 42);
  const bitcoinXpub = text(args, 'bitcoinXpub', 111);
  const bitcoinScanMode = choice(args, 'bitcoinScanMode', ['auto', ...BITCOIN_FORMATS] as const);
  if (existing && (bitcoinXpub !== undefined || bitcoinScanMode !== undefined)) fail('Create a new account to change the Bitcoin public key or scan mode.');
  if (existing && kind !== undefined && kind !== existing.kind) fail('An account type cannot change. Create a new account, then archive or delete this one.');
  if (existing && address !== undefined && address?.toLowerCase() !== existing.address) fail('A wallet address cannot change. Create a new account, then archive or delete this one.');
  if (kind) next.kind = kind;
  if (!existing) {
    if (next.kind === 'evm') {
      if (!address) fail('An EVM wallet needs its address.');
      try { next.address = normalizeAddress(address!); } catch (error) { fail((error as Error).message); }
    } else if (address) fail('Only EVM wallets have an address.');
  }
  const name = text(args, 'name');
  if (name !== undefined) next.name = name.trim();
  if (!next.name) fail('name is required to create an account.');
  applyJurisdiction(args, next);
  const website = optionalText(args, 'websiteUrl', 2000);
  if (website !== undefined) next.websiteUrl = website?.trim() || null;
  next.valuationMode = choice(args, 'valuation', ['detailed', 'account_total'] as const) ?? next.valuationMode;
  // An account is kept by hand or by the one sync its type can use; Binance needs its API key, entered in the app.
  const sync = choice(args, 'sync', ['manual', ...SYNC_SOURCE_IDS] as const);
  if (sync && sync !== 'manual' && SYNC_SOURCES[sync].kind !== next.kind) fail(`${SYNC_SOURCES[sync].provider} sync keeps ${SYNC_SOURCES[sync].kind} accounts only.`);
  if (sync === 'binance' && next.source !== 'binance') fail('Turn Binance sync on in the app, where it takes the read-only API key.');
  if (sync === 'ownit' && next.source !== 'ownit') fail('Turn OwnIt sync on in the app, where you sign in by email.');
  if (sync) next.source = sync;
  if (next.kind === 'bitcoin') {
    if (!existing && !bitcoinXpub) fail('A Bitcoin wallet needs a mainnet account public key.');
    // A new Bitcoin wallet is scanned unless it is kept by hand.
    if (!existing && !sync) next.source = 'bitcoin';
    if (!existing) {
      next.bitcoinXpub = bitcoinXpub;
      next.bitcoinScanMode = bitcoinScanMode;
    }
  } else if (bitcoinXpub !== undefined || bitcoinScanMode !== undefined) fail('Bitcoin public keys belong to Bitcoin accounts.');
  const total = decimal(args, 'totalValueUsd', true);
  const asOf = pastInstant(args, 'asOf', now);
  if (total !== undefined || asOf !== undefined) {
    if (next.valuationMode !== 'account_total' || next.source !== 'manual') fail('totalValueUsd and asOf apply only to a wallet valued by its manual total (valuation: "account_total", sync: "manual").');
    if (total !== undefined) next.totalValueUsd = total;
    if (next.totalValueUsd === null) fail('Give totalValueUsd for this wallet.');
    next.totalObservedAt = asOf ?? now;
  }
  return next;
}

function downsample<T>(rows: T[], limit: number): T[] {
  if (rows.length <= limit) return rows;
  const picked = new Set<number>();
  for (let index = 0; index < limit; index++) picked.add(Math.round(index * (rows.length - 1) / (limit - 1)));
  return [...picked].sort((a, b) => a - b).map(index => rows[index]);
}

export function portfolioTools(backend: AgentBackend, access: AgentAccess, clock: () => string = () => new Date().toISOString()): McpTool[] {
  /** A conflict must reach the caller. A newer version may contain edits the user never approved changing. */
  const mutate = async (action: string, build: (current: { state: PortfolioData; version: number }) => Promise<Record<string, unknown>> | Record<string, unknown>) => {
    const current = await backend.portfolio();
    const payload = await build(current);
    return await backend.call({ action, ...payload, expectedVersion: current.version, idempotencyKey: crypto.randomUUID() }) as { state: PortfolioData; version: number };
  };
  const loadStock = async (symbol: string) => (await backend.call({ action: 'stock_quote', symbol: symbol.toUpperCase() })).instrument as Instrument;
  const totalOf = (data: PortfolioData) => money(evaluatePortfolio(data, clock()).valueUsd);
  const positionResult = (data: PortfolioData, positionId: string) => {
    const now = clock();
    const valuation = evaluatePortfolio(data, now);
    const position = data.positions.find(row => row.id === positionId)!;
    return describePosition(position, data, valuation.items.find(item => item.positionId === positionId), now);
  };
  const idSchema = (description: string) => ({ type: 'string', format: 'uuid', description });
  const decimalSchema = (description: string) => ({ type: ['string', 'number'], description: `${description} Decimal, e.g. "1234.56".` });

  const tools: McpTool[] = [
    {
      name: 'get_portfolio', title: 'Get portfolio', annotations: { readOnlyHint: true, openWorldHint: false },
      description: 'Returns the current portfolio: total value in USD, allocation by asset class, every account and every open position with ids, quantities, prices and USD values. Call this first; the ids are needed by the other tools.',
      inputSchema: { type: 'object', additionalProperties: false, properties: {
        accountId: idSchema('Only this account and its positions.'),
        includeClosed: { type: 'boolean', description: 'Also list closed positions.' },
        includeArchived: { type: 'boolean', description: 'Also list archived accounts.' }
      } },
      run: async args => {
        const accountId = id(args, 'accountId');
        const { state, version } = await backend.portfolio();
        const now = clock();
        const { valuation, total } = summary(state, now);
        const accountValues = new Map(groupValuation(valuation, 'account').map(group => [group.key, group]));
        const items = new Map(valuation.items.filter(item => item.positionId).map(item => [item.positionId!, item]));
        const accounts = state.accounts.filter(account => (!accountId || account.id === accountId) && (!account.archived || flag(args, 'includeArchived')));
        if (accountId && !accounts.length) fail('Account not found. Use an id from get_portfolio.', 'NOT_FOUND', 404);
        const shown = new Set(accounts.map(account => account.id));
        return {
          asOf: now, timezone: state.settings.timezone, version, total,
          allocation: groupValuation(valuation, 'assetClass').map(group => ({ assetClass: group.key, valueUsd: money(group.valueUsd), sharePercent: percent(group.sharePercent) })),
          accounts: accounts.map(account => describeAccount(account, state, accountValues.get(account.id))),
          positions: state.positions.filter(position => shown.has(position.accountId) && (!position.closed || flag(args, 'includeClosed')))
            .map(position => describePosition(position, state, items.get(position.id), now)),
          unitemized: valuation.items.filter(item => !item.positionId && shown.has(item.accountId) && item.kind !== 'account_total')
            .map(item => ({ accountId: item.accountId, name: item.name, valueUsd: money(item.valueUsd) }))
        };
      }
    },
    {
      name: 'get_history', title: 'Get value history', annotations: { readOnlyHint: true, openWorldHint: false },
      description: 'Returns how the total portfolio value changed over a period: the change in USD and percent, and value points over time (evenly thinned to at most `points`). Defaults to the last 30 days.',
      inputSchema: { type: 'object', additionalProperties: false, properties: {
        from: { type: 'string', description: 'Start date, YYYY-MM-DD or ISO date-time. Default: 30 days ago.' },
        to: { type: 'string', description: 'End date, YYYY-MM-DD or ISO date-time. Default: now.' },
        points: { type: 'integer', minimum: 2, maximum: 500, description: 'Maximum number of points to return. Default 60.' }
      } },
      run: async args => {
        const now = clock();
        const from = rangeInstant(args.from, 'from') ?? new Date(Date.parse(now) - 30 * 86_400_000).toISOString();
        const to = rangeInstant(args.to, 'to', true) ?? now;
        if (from > to) fail('from must be before to.');
        const points = args.points === undefined ? 60 : Number.isInteger(args.points) && (args.points as number) >= 2 && (args.points as number) <= 500 ? args.points as number : fail('points must be an integer from 2 to 500.');
        const { state } = await backend.portfolio({ from, to });
        const snapshots = state.snapshots;
        const point = (snapshot: Snapshot) => ({ at: snapshot.timestamp, valueUsd: money(snapshot.valueUsd), assetsUsd: money(snapshot.assetsUsd), liabilitiesUsd: money(snapshot.liabilitiesUsd), quality: snapshot.quality });
        if (!snapshots.length) return { from, to, snapshots: 0, points: [], note: 'No recorded values in this period.' };
        const comparison = compareSnapshots(snapshots[0], snapshots.at(-1)!);
        return {
          from, to, snapshots: snapshots.length, start: point(snapshots[0]), end: point(snapshots.at(-1)!),
          changeUsd: money(comparison.changeUsd), changePercent: percent(comparison.changePercent),
          ...(comparison.compositionChanged ? { note: 'Holdings were added or removed during this period, so the change includes deposits and withdrawals, not only market moves.' } : {}),
          points: downsample(snapshots, points).map(point)
        };
      }
    },
    {
      name: 'find_instruments', title: 'Find stocks, funds and coins', annotations: { readOnlyHint: true, openWorldHint: true },
      description: 'Searches listed stocks and funds (by company name or ticker) and known crypto coins and tokens. Use the returned symbol, instrumentId or coin with save_position.',
      inputSchema: { type: 'object', additionalProperties: false, required: ['query'], properties: {
        query: { type: 'string', minLength: 1, maxLength: 100, description: 'Company name, ticker, coin name or symbol.' },
        type: { type: 'string', enum: ['stock', 'crypto', 'any'], description: 'What to search. Default "any".' }
      } },
      run: async args => {
        const query = text(args, 'query', 100)?.trim() || fail('query is required.');
        const type = choice(args, 'type', ['stock', 'crypto', 'any'] as const) ?? 'any';
        const results: Record<string, unknown>[] = [];
        if (type !== 'stock') {
          const needle = query.toLowerCase();
          const { state } = await backend.portfolio();
          const matches = (...values: (string | null | undefined)[]) => values.some(value => value?.toLowerCase().includes(needle));
          for (const instrument of state.instruments.filter(item => item.assetType === 'crypto' && matches(item.symbol, item.name, item.contractAddress)).slice(0, 15))
            results.push({ type: 'crypto', instrumentId: instrument.id, symbol: instrument.symbol, name: instrument.name, chain: chainById(instrument.chainId)?.name ?? instrument.chainId, contractAddress: instrument.contractAddress, marketPrice: marketPriced(instrument) });
          for (const coin of popularCoins.filter(item => matches(item.id, item.symbol, item.name)))
            results.push({ type: 'crypto', coin: coin.id, symbol: coin.symbol, name: coin.name, marketPrice: false });
        }
        let stockError: string | undefined;
        if (type !== 'crypto') {
          try {
            const stocks = (await backend.call({ action: 'search_stocks', query })).stocks as { symbol: string; name: string; exchange: string | null; assetType: 'equity' | 'fund' }[];
            results.push(...stocks.map(stock => ({ type: stock.assetType === 'fund' ? 'fund' : 'stock', symbol: stock.symbol, name: stock.name, exchange: stock.exchange, marketPrice: true })));
          } catch (error) { if (type === 'stock') throw error; stockError = error instanceof Error ? error.message : 'Stock search is unavailable.'; }
        }
        return { results, ...(stockError ? { stockSearchError: stockError } : {}), ...(!results.length ? { note: 'Nothing found. A coin can still be added by its CoinGecko id (coin) or by chainId and contractAddress; an unlisted security by symbol and exchange.' } : {}) };
      }
    },
    {
      name: 'save_account', title: 'Add or update an account', annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description: 'Creates an account (omit id) or changes an existing one (pass id and only the fields to change). Supports banks, brokers, exchanges, EVM wallets and watch-only Bitcoin wallets.',
      inputSchema: { type: 'object', additionalProperties: false, properties: {
        id: idSchema('Account to change. Omit to create a new account.'),
        name: { type: 'string', maxLength: 200, description: 'Display name, e.g. "Interactive Brokers". Required when creating.' },
        kind: { type: 'string', enum: ACCOUNT_KINDS, description: 'Account type; set only when creating. Default "bank".' },
        address: { type: 'string', description: 'EVM wallet address (0x…); required for kind "evm", set only when creating.' },
        bitcoinXpub: { type: 'string', description: 'Bitcoin mainnet account public key (xpub, ypub or zpub). Required for Bitcoin accounts on creation.' },
        bitcoinScanMode: { type: 'string', enum: ['auto', ...BITCOIN_FORMATS], description: 'Optional for xpub. Auto searches Legacy, Nested SegWit and Native SegWit. ypub and zpub select their own format.' },
        jurisdiction: { type: ['string', 'null'], description: 'Two-letter ISO country code such as CY or AE, or "decentralized" for self-custody; null clears it. Unset, EVM and Bitcoin wallets count as decentralized and other accounts as unspecified.' },
        websiteUrl: { type: ['string', 'null'], description: 'HTTPS website whose icon represents the account.' },
        valuation: { type: 'string', enum: ['detailed', 'account_total'], description: 'Wallets kept by hand (sync "manual") only: "detailed" values each position, "account_total" uses one total.' },
        sync: { type: 'string', enum: ['manual', ...SYNC_SOURCE_IDS], description: 'Where the balances come from. "manual" keeps them by hand. DeBank syncs EVM wallets with a browser, Bitcoin wallets scan by default, and Binance and OwnIt sync are configured in the web app.' },
        totalValueUsd: decimalSchema('Total wallet value in USD, for valuation "account_total" with sync "manual".'),
        asOf: { type: 'string', description: 'When totalValueUsd was checked: YYYY-MM-DD or ISO date-time. Default now.' }
      } },
      run: async args => {
        let accountId = '';
        const result = await mutate('save_account', ({ state }) => { const account = buildAccount(args, state, clock()); accountId = account.id; return { account }; });
        const account = result.state.accounts.find(row => row.id === accountId)!;
        const valuation = evaluatePortfolio(result.state, clock());
        const group = groupValuation(valuation, 'account').find(group => group.key === accountId);
        return { account: describeAccount(account, result.state, group), portfolioValueUsd: money(valuation.valueUsd) };
      }
    },
    {
      name: 'archive_account', title: 'Archive or restore an account', annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description: 'Archives an account so it and its positions leave the current portfolio (history keeps them), or restores an archived account with restore: true. Confirm with the user first.',
      inputSchema: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: idSchema('Account to archive or restore.'), restore: { type: 'boolean', description: 'Restore an archived account instead.' } } },
      run: async args => {
        const accountId = id(args, 'id') ?? fail('id is required.');
        const restore = flag(args, 'restore') ?? false;
        const result = await mutate(restore ? 'save_account' : 'archive_account', ({ state }) => {
          const account = state.accounts.find(row => row.id === accountId) ?? fail('Account not found. Use an id from get_portfolio.', 'NOT_FOUND', 404);
          if (account.archived !== restore) fail(restore ? 'This account is not archived.' : 'This account is already archived.');
          return restore ? { account: { ...account, archived: false } } : { id: account.id, version: account.version };
        });
        return { accountId, archived: !restore, portfolioValueUsd: totalOf(result.state) };
      }
    },
    {
      name: 'delete_account', title: 'Delete an account', annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      description: 'Permanently deletes an account (active or archived) with its positions and their recorded balances; a wallet address can then be added again. Past portfolio totals in history keep its value. This cannot be undone: confirm with the user first, and prefer archive_account when they may need the account later.',
      inputSchema: { type: 'object', additionalProperties: false, required: ['id', 'expectedVersion'], properties: {
        id: idSchema('Account to delete.'),
        expectedVersion: { type: 'integer', minimum: 0, description: 'Top-level version from the get_portfolio result reviewed by the user. Confirm again after any change.' }
      } },
      run: async args => {
        const accountId = id(args, 'id') ?? fail('id is required.');
        const expected = args.expectedVersion;
        if (typeof expected !== 'number' || !Number.isSafeInteger(expected) || expected < 0) fail('expectedVersion must be the portfolio version from get_portfolio.');
        let name = '', positions = 0;
        const result = await mutate('delete_account', ({ state, version }) => {
          if (version !== expected) fail('The portfolio changed. Review get_portfolio and confirm the deletion again.', 'VERSION_CONFLICT', 409);
          const account = state.accounts.find(row => row.id === accountId) ?? fail('Account not found. Use an id from get_portfolio with includeArchived: true.', 'NOT_FOUND', 404);
          name = account.name;
          positions = state.positions.filter(row => row.accountId === account.id).length;
          return { id: account.id, version: account.version };
        });
        return { accountId, name, deleted: true, positionsDeleted: positions, portfolioValueUsd: totalOf(result.state) };
      }
    },
    {
      name: 'save_position', title: 'Add or update a position', annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      description: [
        'Creates a position (omit id; give accountId and type) or changes one (give id and only the fields that change, e.g. a new quantity).',
        'cash/deposit: quantity and currency; valued at the exchange rate.',
        'stock/fund: symbol (a ticker from find_instruments) and quantity; priced automatically. For an unlisted security give symbol and exchange with unitPrice.',
        'crypto: quantity plus instrumentId (from find_instruments), coin (a CoinGecko id such as "bitcoin") or chainId with contractAddress/native; unitPrice unless marketPrice is true.',
        'defi/private/other: name and totalValue (in currency), or quantity with unitPrice.',
        'Changing a value records it as checked now (or at asOf).'
      ].join(' '),
      inputSchema: { type: 'object', additionalProperties: false, properties: {
        id: idSchema('Position to change. Omit to create a new position.'),
        accountId: idSchema('Account that holds the position. Required when creating.'),
        type: { type: 'string', enum: [...POSITION_TYPES], description: 'Required when creating.' },
        name: { type: 'string', maxLength: 200, description: 'Display name. Defaults to the ticker, coin or currency.' },
        quantity: decimalSchema('Units held: shares, coins, or the cash amount.'),
        currency: { type: 'string', minLength: 3, maxLength: 3, description: 'ISO 4217 code. For cash and deposits, the cash currency; otherwise the currency of unitPrice/totalValue. Default USD, or the ticker currency.' },
        valuation: { type: 'string', enum: ['market', 'manual_price', 'manual_total'], description: 'How the position is valued. Usually inferred: market for tickers, manual_price with unitPrice, manual_total with totalValue.' },
        unitPrice: decimalSchema('Price per unit in currency (valuation manual_price).'),
        totalValue: decimalSchema('Total value in currency (valuation manual_total).'),
        symbol: { type: 'string', description: 'Stock or fund ticker as returned by find_instruments (e.g. "AAPL", "VWCE.DE"); for crypto, an optional display symbol.' },
        exchange: { type: 'string', description: 'With symbol: exchange of an unlisted security, valued by hand.' },
        instrumentId: { type: 'string', description: 'A shared instrument id from find_instruments.' },
        coin: { type: 'string', description: 'CoinGecko coin id, e.g. "bitcoin", "ethereum".' },
        chainId: { type: ['string', 'null'], description: 'EVM chain id, e.g. "1" Ethereum, "8453" Base, "42161" Arbitrum. For tokens with contractAddress or native, and as the chain of a DeFi position.' },
        contractAddress: { type: 'string', description: 'ERC-20 token contract address.' },
        native: { type: 'boolean', description: 'The chain\'s native coin (with chainId).' },
        direction: { type: 'string', enum: ['asset', 'liability'], description: '"liability" for debts such as loans. Default "asset".' },
        asOf: { type: 'string', description: 'When the balance was checked: YYYY-MM-DD or ISO date-time. Default now.' },
        locked: { type: 'boolean', description: 'Whether the funds are locked (cannot be withdrawn now).' },
        unlockDate: { type: ['string', 'null'], description: 'Unlock or maturity date, YYYY-MM-DD; null removes it.' },
        entryPrice: { type: ['string', 'number', 'null'], description: 'Average purchase price per unit in currency, to track profit; null removes it.' },
        feePercent: { type: ['string', 'number', 'null'], description: 'Management fee as a percent of the invested amount (needs entryPrice).' },
        feeAmount: { type: ['string', 'number', 'null'], description: 'General commission as a fixed amount in the entry currency, deducted before the profit fee. Use instead of feePercent.' },
        profitFeePercent: { type: ['string', 'number', 'null'], description: 'Performance fee as a percent of profit (needs entryPrice).' },
        protocol: { type: ['string', 'null'], description: 'DeFi protocol name.' },
        note: { type: ['string', 'null'], maxLength: 4000 },
        withdrawalRestriction: { type: ['string', 'null'], maxLength: 4000, description: 'Withdrawal terms, e.g. notice period.' },
        priceReminder: { type: ['string', 'null'], enum: [...PRICE_REMINDERS, null], description: 'How often to ask for a fresh confirmation of a hand-entered price or total; "never" stops asking. null returns to the default: quarterly for private and other assets, weekly otherwise.' },
        jurisdiction: { type: ['string', 'null'], description: 'Two-letter ISO country code such as CY or AE, or "decentralized"; null clears it. Unset, the position takes its account’s effective jurisdiction.' },
        websiteUrl: { type: ['string', 'null'], description: 'HTTPS website whose icon represents the position.' }
      } },
      run: async args => {
        let positionId = '';
        const result = await mutate('save_position', async ({ state }) => {
          const position = await buildPosition(args, state, clock(), loadStock);
          positionId = position.id;
          return { position };
        });
        return { position: positionResult(result.state, positionId), portfolioValueUsd: totalOf(result.state) };
      }
    },
    {
      name: 'close_position', title: 'Close a position', annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description: 'Closes a position that is no longer held (sold, withdrawn, matured). It leaves the current portfolio; history keeps it. Confirm with the user first.',
      inputSchema: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: idSchema('Position to close.') } },
      run: async args => {
        const positionId = id(args, 'id') ?? fail('id is required.');
        const result = await mutate('close_position', ({ state }) => {
          const position = state.positions.find(row => row.id === positionId) ?? fail('Position not found. Use an id from get_portfolio.', 'NOT_FOUND', 404);
          if (position.closed) fail('This position is already closed.');
          return { id: position.id, version: position.version };
        });
        return { positionId, closed: true, portfolioValueUsd: totalOf(result.state) };
      }
    },
    {
      name: 'confirm_positions', title: 'Confirm balances are unchanged', annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description: 'Records that the balances of these manual positions were checked now and are unchanged, which clears their stale warning. To change a balance use save_position instead.',
      inputSchema: { type: 'object', additionalProperties: false, required: ['ids'], properties: { ids: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'string', format: 'uuid' }, description: 'Positions to confirm.' } } },
      run: async args => {
        const ids = Array.isArray(args.ids) && args.ids.length && args.ids.length <= 50 && args.ids.every(value => typeof value === 'string' && isUuid(value)) ? [...new Set(args.ids as string[])] : fail('ids must list 1 to 50 position ids.');
        const confirmed: string[] = [], failed: { id: string; error: string }[] = [];
        const { state, version } = await backend.portfolio();
        const positions = new Map(state.positions.map(row => [row.id, row]));
        for (const id of ids) {
          const row = positions.get(id);
          if (!row) failed.push({ id, error: 'Position not found.' });
          else if (row.closed || row.source !== 'manual') failed.push({ id, error: 'Only current manual balances can be confirmed.' });
          else confirmed.push(id);
        }
        if (!confirmed.length) return { confirmed, failed };
        const result = await backend.call({ action: 'confirm_positions', ids: confirmed, expectedVersion: version, idempotencyKey: crypto.randomUUID() });
        return { confirmed, failed, portfolioValueUsd: totalOf(result.state) };
      }
    },
    {
      name: 'refresh_prices', title: 'Refresh prices', annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      description: 'Fetches current exchange rates and market prices now (and syncs DeBank, Bitcoin and Binance balances when due). Prices also refresh automatically every hour.',
      inputSchema: { type: 'object', additionalProperties: false, properties: { accountId: idSchema('Sync only this DeBank, Bitcoin or Binance account.') } },
      run: async args => {
        const accountId = id(args, 'accountId');
        const response = await backend.call({ action: 'refresh', trigger: 'manual', ...(accountId ? { accountId } : {}) });
        const refresh = response.refresh ?? {};
        const status = refresh.status ?? 'unknown';
        const note = refreshStatusMessage(status);
        return { status, ...(note ? { note } : {}), errors: refresh.errors ?? [], ...(refresh.nextAvailableAt ? { nextAvailableAt: refresh.nextAvailableAt } : {}), portfolioValueUsd: totalOf(response.state) };
      }
    },
    {
      name: 'update_settings', title: 'Update preferences', annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: 'Changes the portfolio time zone, clock format and how the app shows numbers and money.',
      inputSchema: { type: 'object', additionalProperties: false, properties: {
        timezone: { type: 'string', description: 'IANA time zone, e.g. "Europe/Berlin".' },
        timeFormat: { type: 'string', enum: ['24h', '12h'] },
        numberFormat: { type: 'string', enum: [...NUMBER_FORMATS], description: 'Digit grouping and decimal mark: comma_dot 1,234.56; space_comma 1 234,56; dot_comma 1.234,56; apostrophe_dot 1’234.56.' },
        currencyFormat: { type: 'string', enum: [...CURRENCY_FORMATS], description: 'Currency sign or ISO code, before or after the amount: symbol_before $1,234; symbol_after 1,234 $; code_before USD 1,234; code_after 1,234 USD.' }
      } },
      run: async args => {
        const timezone = text(args, 'timezone', 100);
        const timeFormat = choice(args, 'timeFormat', ['24h', '12h'] as const);
        const numberFormat = choice(args, 'numberFormat', NUMBER_FORMATS);
        const currencyFormat = choice(args, 'currencyFormat', CURRENCY_FORMATS);
        const result = await mutate('save_settings', ({ state }) => ({ settings: { timezone: timezone ?? state.settings.timezone, timeFormat: timeFormat ?? state.settings.timeFormat, numberFormat: numberFormat ?? state.settings.numberFormat, currencyFormat: currencyFormat ?? state.settings.currencyFormat } }));
        const { settings } = result.state;
        return { settings: { timezone: settings.timezone, timeFormat: settings.timeFormat ?? '24h', numberFormat: settings.numberFormat ?? DEFAULT_NUMBER_STYLE.numberFormat, currencyFormat: settings.currencyFormat ?? DEFAULT_NUMBER_STYLE.currencyFormat } };
      }
    },
    {
      name: 'export_portfolio', title: 'Export portfolio', annotations: { readOnlyHint: true, openWorldHint: false },
      description: 'Exports current manual positions as CSV (the format import_positions_csv reads), or the full backup as JSON (accounts, positions, history).',
      inputSchema: { type: 'object', additionalProperties: false, required: ['format'], properties: { format: { type: 'string', enum: ['csv', 'json'] } } },
      run: async args => {
        const format = choice(args, 'format', ['csv', 'json'] as const) ?? fail('format is required.');
        if (format === 'csv') return { format, content: (await backend.call({ action: 'export_csv' })).csv };
        const backup = (await backend.call({ action: 'export_json' })).backup as string;
        if (backup.length > 1_000_000) fail('The full backup is larger than 1 MB. Download it from Settings in the web app instead.', 'EXPORT_TOO_LARGE', 413);
        return { format, content: backup };
      }
    },
    {
      name: 'import_positions_csv', title: 'Import positions from CSV', annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description: `Adds positions from CSV text to existing accounts. First call without confirm to preview the rows and problems, show them to the user, then call again with confirm: true (and rows to import only some). Columns: ${csvColumns.filter(column => !optionalCsvColumns.includes(column)).join(', ')}; optional: ${optionalCsvColumns.join(', ')}. export_portfolio with format "csv" shows the exact format.`,
      inputSchema: { type: 'object', additionalProperties: false, required: ['csv'], properties: {
        csv: { type: 'string', description: 'CSV text with a header row.' },
        timezone: { type: 'string', description: 'IANA time zone for observed_at values without an offset.' },
        confirm: { type: 'boolean', description: 'Import now. Without it, only a preview is returned.' },
        rows: { type: 'array', items: { type: 'string' }, description: 'Row ids from the preview to import. Default: rows without duplicate or price scale warnings. Ask the user to verify the scale before explicitly selecting a flagged row.' }
      } },
      run: async args => {
        const csv = text(args, 'csv', 4_000_000) ?? fail('csv is required.');
        const timezone = text(args, 'timezone', 100);
        const preview = (await backend.call({ action: 'preview_csv', csv, ...(timezone ? { timezone } : {}) })).preview as ReturnType<typeof import('../domain/transfer.ts').parsePositionCsv>;
        if (!flag(args, 'confirm')) return {
          preview: true, issues: preview.issues,
          rows: preview.positions.map(position => ({ row: position.id, accountId: position.accountId, name: position.name, type: positionType(position), quantity: position.quantity, currency: position.currency, valuation: position.valuationMode, unitPrice: position.manualUnitPrice, totalValue: position.manualTotalValue, possibleDuplicate: preview.duplicates.includes(position.id), priceScaleWarning: preview.scaleWarnings[position.id] }))
        };
        if (preview.issues.length) fail(`Fix the CSV first: ${preview.issues.slice(0, 5).map(issue => `${issue.path}: ${issue.message}`).join('; ')}`, 'INVALID_DATA', 422);
        const rows = args.rows === undefined ? preview.positions.filter(position => !preview.duplicates.includes(position.id) && !preview.scaleWarnings[position.id]).map(position => position.id)
          : Array.isArray(args.rows) && args.rows.every(row => typeof row === 'string') ? args.rows as string[] : fail('rows must list row ids from the preview.');
        if (!rows.length) fail('No rows to import.');
        const result = await mutate('import_csv', () => ({ csv, selectedRows: rows, ...(timezone ? { timezone } : {}) }));
        return { imported: rows.length, portfolioValueUsd: totalOf(result.state) };
      }
    }
  ];
  return tools.filter(tool => access === 'write' || tool.annotations.readOnlyHint);
}
