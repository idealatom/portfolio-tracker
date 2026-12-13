import { isJurisdiction } from './jurisdictions.ts';
import { bitcoinAccountKey, BITCOIN_FORMATS } from './bitcoin.ts';
import type { Account, Instrument, PortfolioData, Position, ValidationIssue } from './types.ts';
import { ACCOUNT_KINDS, ASSET_TYPES, BALANCE_SOURCES, PRICE_REMINDERS, VALUATION_MODES } from './types.ts';
import { accountWithAddress, BITCOIN_WALLET_LIMIT, duplicateAddressMessage } from './accounts.ts';
import { isCurrencyCode } from '../catalog.ts';
import { Decimal } from './decimal.ts';
import { isWebsiteUrl } from '../shared/icon-origins.ts';
import { eip55 } from './records.ts';
import { isSynced, SYNC_SOURCES } from './sync-sources.ts';

export function isDecimal(value: unknown, allowNegative = false): value is string {
  return typeof value === 'string' && value.length <= 160 && (allowNegative ? /^-?\d+(?:\.\d+)?$/ : /^\d+(?:\.\d+)?$/).test(value);
}

export function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return false;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return false;
  const day = value.slice(0, 10), [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, date)).toISOString().slice(0, 10) === day;
}

export function isIsoDay(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && isIsoDate(`${value}T00:00:00Z`);
}

export function normalizeAddress(value: string): string {
  if (typeof value !== 'string' || !/^0x[\da-fA-F]{40}$/.test(value)) throw new Error('Enter a 20-byte EVM address (0x plus 40 hexadecimal characters)');
  return value.toLowerCase();
}

export function checksumAddress(value: string): string { return eip55(normalizeAddress(value)); }

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value);
}

export const yahooSymbolPattern = /^[A-Z0-9][A-Z0-9.^=-]{0,63}$/;

export const ownItSlugPattern = /^[a-z0-9][a-z0-9-]{0,159}$/;

export function isOwnItListing(row: Instrument): boolean {
  return row.provider === 'ownit' && row.assetType === 'equity' && row.currency === 'USD'
    && row.quoteUnitFactor === '1' && !!row.exchange && !!row.providerId
    && ownItSlugPattern.test(row.providerId) && yahooSymbolPattern.test(row.symbol)
    && (row.id === 'ownit:' + row.providerId || isUuid(row.id));
}

export function isYahooListing(row: Instrument) {
  return row.provider === 'yahoo' && (row.assetType === 'equity' || row.assetType === 'fund')
    && row.providerId === row.symbol && yahooSymbolPattern.test(row.symbol) && !!row.exchange?.trim()
    && (row.id === `yahoo:${row.symbol}` || /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(row.id));
}

export function instrumentIdentity(instrument: Instrument): string {
  if (typeof instrument.id !== 'string' || !instrument.id || typeof instrument.name !== 'string' || !instrument.name || typeof instrument.symbol !== 'string' || typeof instrument.native !== 'boolean') throw new Error('Invalid instrument metadata');
  for (const field of ['provider', 'providerId', 'exchange', 'isin', 'chainId', 'contractAddress', 'iconUrl'] as const)
    if (instrument[field] !== null && typeof instrument[field] !== 'string') throw new Error('Invalid instrument metadata');
  if (instrument.iconUrl !== null && !/^https:\/\//.test(instrument.iconUrl)) throw new Error('Instrument images require HTTPS');
  if (!isCurrencyCode(instrument.currency)) throw new Error('Unknown currency code');
  if (!isDecimal(instrument.quoteUnitFactor) || new Decimal(instrument.quoteUnitFactor).lte(0)) throw new Error('Quote unit factor must be positive');
  if (instrument.assetType === 'cash') return `cash:${instrument.currency}`;
  if (instrument.assetType === 'crypto') {
    if (instrument.chainId && !/^[1-9]\d*$/.test(instrument.chainId)) throw new Error('A numeric EVM chain ID is required');
    if (instrument.native) {
      if (!instrument.chainId || instrument.contractAddress) throw new Error('Native assets require a chain and no ERC-20 contract');
      return `native:${instrument.chainId}`;
    }
    if (instrument.contractAddress) {
      if (!instrument.chainId) throw new Error('ERC-20 tokens require a chain ID');
      return `erc20:${instrument.chainId}:${normalizeAddress(instrument.contractAddress)}`;
    }
    if (!instrument.provider || !instrument.providerId) throw new Error('Choose a verified provider asset ID; a symbol is insufficient');
    return `crypto:${instrument.provider}:${instrument.providerId}`;
  }
  if (instrument.assetType === 'equity' || instrument.assetType === 'fund') {
    if (!instrument.exchange || !(instrument.providerId || instrument.symbol)) throw new Error('Exchange and exact symbol are required');
    return `${instrument.assetType}:${instrument.exchange.toUpperCase()}:${instrument.providerId || instrument.symbol}:${instrument.currency}:${new Decimal(instrument.quoteUnitFactor).toFixed()}`;
  }
  return `other:${instrument.id}`;
}

export function validateAccount(account: Account, accounts: Account[]): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const add = (path: string, message: string) => issues.push({ path, message });
  if (!account || typeof account !== 'object') return [{ path: 'account', message: 'Account must be an object' }];
  for (const field of ['id', 'ownerId'] as const) if (typeof account[field] !== 'string' || !account[field]) add(field, 'A record identifier is required');
  for (const field of ['detailComplete', 'stale', 'archived'] as const) if (typeof account[field] !== 'boolean') add(field, 'Expected a boolean');
  if (typeof account.name !== 'string' || !account.name.trim() || account.name.length > 200) add('name', 'Enter an account name of up to 200 characters');
  if (account.binanceUid !== undefined && (account.source !== 'binance' || typeof account.binanceUid !== 'string'
    || !/^[1-9][0-9]{0,15}$/.test(account.binanceUid))) add('binanceUid', 'Invalid Binance account UID');
  if (account.ownitId !== undefined && (account.source !== 'ownit' || !isUuid(account.ownitId))) add('ownitId', 'Invalid OwnIt account ID');
  if (account.jurisdiction !== undefined && !isJurisdiction(account.jurisdiction)) add('jurisdiction', 'Use a two-letter country code or "decentralized"');
  if (account.websiteUrl != null && !isWebsiteUrl(account.websiteUrl)) add('websiteUrl', 'Enter an HTTPS website URL without sign-in details');
  if (!ACCOUNT_KINDS.includes(account.kind)) add('kind', 'Invalid account kind');
  if (!['detailed', 'account_total'].includes(account.valuationMode)) add('valuationMode', 'Invalid account valuation mode');
  // Every account is kept by hand or by the one sync its type can use.
  if (isSynced(account) ? SYNC_SOURCES[account.source]?.kind !== account.kind
    || ((account.source === 'binance' || account.source === 'ownit') && account.totalValueUsd !== null)
    : account.source !== 'manual') add('source', 'Invalid account source');
  if (account.valuationMode === 'account_total' && account.kind !== 'evm' && account.kind !== 'bitcoin') add('valuationMode', 'Account totals are available for wallets only');
  if (account.valuationMode === 'account_total' && account.source === 'bitcoin') add('valuationMode', 'A Bitcoin sync values the wallet by its balance; enter a total by hand instead');
  if (account.kind === 'evm') {
    try {
      normalizeAddress(account.address!);
      const matching = accountWithAddress(account, accounts);
      if (matching) add('address', duplicateAddressMessage(matching));
    } catch (error) { add('address', (error as Error).message); }
  } else if (account.address !== null) add('address', 'Only EVM accounts have an address');
  if (account.kind === 'bitcoin') {
    try {
      const parsed = bitcoinAccountKey(account.bitcoinXpub);
      const mode = account.bitcoinScanMode;
      if (mode !== undefined && (!['auto', ...BITCOIN_FORMATS].includes(mode) || (parsed.format && parsed.format !== mode))) {
        add('bitcoinScanMode', 'Choose a format that matches the public key.');
      }
      if (accounts.some(other => other.ownerId === account.ownerId && other.id !== account.id && other.bitcoinXpub === parsed.xpub)) {
        add('bitcoinXpub', 'This Bitcoin account is already tracked. Restore or delete it if archived.');
      }
    } catch (error) { add('bitcoinXpub', (error as Error).message); }
  } else if (account.bitcoinXpub !== undefined || account.bitcoinScanMode !== undefined) {
    add('bitcoinXpub', 'Bitcoin public keys belong to Bitcoin accounts.');
  }
  if (account.totalValueUsd !== null && !isDecimal(account.totalValueUsd, true)) add('totalValueUsd', 'Enter a decimal value');
  if (account.totalObservedAt !== null && !isIsoDate(account.totalObservedAt)) add('totalObservedAt', 'Use an ISO date with a timezone offset');
  if (account.source === 'manual' && account.totalValueUsd !== null && account.totalObservedAt === null) add('totalObservedAt', 'A confirmed total needs an observation date');
  if (!Number.isInteger(account.version) || account.version < 0) add('version', 'Invalid record version');
  return issues;
}

export function validatePosition(position: Position, instruments: Instrument[]): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const add = (path: string, message: string) => issues.push({ path, message });
  if (!position || typeof position !== 'object') return [{ path: 'position', message: 'Position must be an object' }];
  for (const field of ['id', 'ownerId', 'accountId'] as const) if (typeof position[field] !== 'string' || !position[field]) add(field, 'A record identifier is required');
  for (const field of ['stale', 'closed'] as const) if (typeof position[field] !== 'boolean') add(field, 'Expected a boolean');
  for (const field of ['note', 'withdrawalRestriction'] as const) if (typeof position[field] !== 'string' || position[field].length > 4000) add(field, 'Enter text of up to 4000 characters');
  for (const field of ['chainId', 'protocol', 'pool', 'instrumentId', 'observationId'] as const) if (position[field] !== null && typeof position[field] !== 'string') add(field, 'Expected text or null');
  if (position.chainId !== null && !/^[1-9]\d*$/.test(position.chainId)) add('chainId', 'A numeric EVM chain ID is required');
  if (typeof position.name !== 'string' || !position.name.trim() || position.name.length > 200) add('name', 'Enter a position name of up to 200 characters');
  if (!ASSET_TYPES.includes(position.assetType)) add('assetType', 'Invalid asset type');
  if (!['standard', 'bank_deposit', 'defi'].includes(position.kind)) add('kind', 'Invalid position kind');
  if (!['asset', 'liability'].includes(position.direction)) add('direction', 'Invalid direction');
  if (!VALUATION_MODES.includes(position.valuationMode)) add('valuationMode', 'Invalid valuation mode');
  if (position.assetType === 'private' && position.valuationMode === 'market') add('valuationMode', 'Private investments use manual valuation. Choose Stocks after listing.');
  if (!BALANCE_SOURCES.includes(position.source)) add('source', 'Invalid observation source');
  if (!isCurrencyCode(position.currency)) add('currency', 'Unknown currency code');
  if (!isIsoDate(position.observedAt)) add('observedAt', 'Use an ISO date with a timezone offset');
  if (position.priceObservedAt !== null && !isIsoDate(position.priceObservedAt)) add('priceObservedAt', 'Use an ISO date with a timezone offset');
  if (position.priceReminder !== undefined && !PRICE_REMINDERS.includes(position.priceReminder)) add('priceReminder', 'Choose a valid price reminder interval.');
  if (position.unlockAt !== null && !isIsoDate(position.unlockAt)) add('unlockAt', 'Use an ISO date with a timezone offset');
  if (position.locked !== undefined && typeof position.locked !== 'boolean') add('locked', 'Expected a boolean');
  if (position.locked === false && position.unlockAt !== null) add('unlockAt', 'An available position cannot have an unlock date');
  if (position.entryPrice !== undefined) {
    if (!isDecimal(position.entryPrice) || new Decimal(position.entryPrice).lte(0)) add('entryPrice', 'Entry price must be positive');
    if (position.quantity === null || position.direction !== 'asset' || !['manual', 'ownit'].includes(position.source)) add('entryPrice', 'Entry price requires an asset quantity and a source that provides investment terms');
  }
  for (const field of ['feePercent', 'profitFeePercent'] as const) if (position[field] !== undefined) {
    if (!isDecimal(position[field]) || new Decimal(position[field]).gt(100)) add(field, 'Commission must be between 0 and 100 percent');
    if (position.entryPrice === undefined) add('entryPrice', 'Enter the entry price to calculate commissions');
  }
  if (position.feeAmount !== undefined) {
    if (!isDecimal(position.feeAmount)) add('feeAmount', 'Fixed commission must be a nonnegative amount');
    if (position.feePercent !== undefined) add('feeAmount', 'Use either an amount or a percentage for the general commission');
    if (position.entryPrice === undefined) add('entryPrice', 'Enter the entry price to calculate commissions');
  }
  if (position.debankSourceId !== undefined && (position.source !== 'debank' || typeof position.debankSourceId !== 'string' || !/^(token|protocol):[a-z0-9_:-]{1,256}$/.test(position.debankSourceId))) add('debankSourceId', 'Invalid DeBank row identity.');
  if (position.debankRoundingUsd !== undefined && (position.source !== 'debank' || !isDecimal(position.debankRoundingUsd))) add('debankRoundingUsd', 'Invalid DeBank rounding precision.');
  if (position.priceMismatch !== undefined && (position.source !== 'debank' || typeof position.priceMismatch !== 'boolean')) add('priceMismatch', 'Price checks belong to DeBank holdings.');
  if (position.sourceValueUsd !== undefined && (!isDecimal(position.sourceValueUsd) || position.source !== 'debank' || position.valuationMode !== 'market')) add('sourceValueUsd', 'A source value belongs to a market-priced wallet holding');
  if (position.quantity !== null && !isDecimal(position.quantity)) add('quantity', 'Quantity must be a nonnegative decimal string');
  if (position.manualUnitPrice !== null && !isDecimal(position.manualUnitPrice)) add('manualUnitPrice', 'Unit price must be a nonnegative decimal string');
  if (position.manualTotalValue !== null && !isDecimal(position.manualTotalValue, position.kind === 'defi' && position.direction === 'asset')) add('manualTotalValue', 'Enter a valid decimal value; debt magnitudes must be nonnegative');
  if (position.valuationMode !== 'manual_total' && position.quantity === null) add('quantity', 'Quantity is required for this valuation mode');
  if (position.valuationMode === 'manual_price' && position.manualUnitPrice === null) add('manualUnitPrice', 'Unit price is required');
  if (position.valuationMode === 'manual_total' && position.manualTotalValue === null) add('manualTotalValue', 'Total value is required');
  if (position.valuationMode !== 'manual_price' && position.manualUnitPrice !== null) add('manualUnitPrice', 'Unit price is only allowed in manual price mode');
  if (position.valuationMode !== 'manual_total' && position.manualTotalValue !== null) add('manualTotalValue', 'Total value is only allowed in manual total mode');
  if (position.assetType === 'cash' || position.kind === 'bank_deposit') {
    if (position.valuationMode !== 'fx' || position.manualUnitPrice !== null || position.manualTotalValue !== null) add('valuationMode', 'Cash and deposits use the shared exchange rate; personal FX and USD overrides are not allowed');
    if (position.kind === 'bank_deposit' && position.assetType !== 'cash') add('assetType', 'Bank deposits are cash instruments');
  } else if (position.valuationMode === 'fx') add('valuationMode', 'FX valuation is for cash and deposits only');
  if (position.kind === 'defi' && position.assetType !== 'crypto') add('assetType', 'DeFi positions are crypto');
  const instrument = instruments.find(item => item.id === position.instrumentId) ?? position.privateInstrument;
  if (position.instrumentId && !instruments.some(item => item.id === position.instrumentId)) add('instrumentId', 'Unknown instrument');
  if (position.instrumentId && position.privateInstrument) add('privateInstrument', 'Use a shared instrument or private identity, not both');
  if (instrument) {
    try { instrumentIdentity(instrument); } catch (error) { add('instrumentId', (error as Error).message); }
    if (instrument.assetType !== position.assetType) add('assetType', 'Position type must match the instrument');
    if (position.assetType === 'cash' && instrument.currency !== position.currency) add('currency', 'Cash currency must match the instrument');
    if (position.chainId && instrument.chainId && position.chainId !== instrument.chainId) add('chainId', 'Position chain must match the instrument');
  } else if (position.kind === 'standard' && (position.assetType === 'crypto' || ['equity', 'fund'].includes(position.assetType) && position.entryPrice === undefined)) add('instrumentId', 'Enter an exact instrument identity');
  if (position.valuationMode === 'market' && !(position.entryPrice !== undefined && !position.instrumentId) && (!position.instrumentId || !instrument?.provider || !instrument.providerId)) add('instrumentId', 'Market valuation requires a verified provider instrument');
  if (position.jurisdiction !== undefined && !isJurisdiction(position.jurisdiction)) add('jurisdiction', 'Use a two-letter country code or "decentralized"');
  if (position.websiteUrl != null && !isWebsiteUrl(position.websiteUrl)) add('websiteUrl', 'Enter an HTTPS website URL without sign-in details');
  if (position.breakdown) for (const [key, value] of Object.entries(position.breakdown)) if (value !== null && !isDecimal(value)) add(`breakdown.${key}`, 'Breakdown values must be nonnegative decimals');
  if (!Number.isInteger(position.version) || position.version < 0) add('version', 'Invalid record version');
  return issues;
}

export function validatePortfolio(data: PortfolioData): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  for (const account of data.accounts) {
    const path = `accounts.${account.id}`;
    issues.push(...validateAccount(account, data.accounts).map(issue => ({ ...issue, path: `${path}.${issue.path}` })));
    if (account.kind === 'bitcoin' && (!account.bitcoinXpub?.startsWith('xpub') || account.bitcoinScanMode === undefined)) {
      issues.push({ path, message: 'Stored Bitcoin wallets require a canonical xpub and a scan mode' });
    }
  }
  if (data.accounts.filter(account => account.kind === 'bitcoin' && !account.archived).length > BITCOIN_WALLET_LIMIT) {
    issues.push({ path: 'accounts', message: `A portfolio supports up to ${BITCOIN_WALLET_LIMIT} active Bitcoin wallets` });
  }
  const bitcoinPositions = new Set<string>();
  for (const position of data.positions) {
    issues.push(...validatePosition(position, data.instruments).map(issue => ({ ...issue, path: `positions.${position.id}.${issue.path}` })));
    const account = data.accounts.find(item => item.id === position.accountId);
    if (account && position.source === 'bitcoin' && account.kind !== 'bitcoin') {
      issues.push({ path: `positions.${position.id}.source`, message: 'Bitcoin balances can only come from a Bitcoin wallet sync' });
    }
    if (account?.source === 'debank' && position.source !== 'debank' && !position.closed) {
      issues.push({ path: `positions.${position.id}.source`, message: 'An active manual holding in a synced DeBank wallet may count twice. Move it to a manual account first.' });
    }
    if (account?.source === 'bitcoin' && position.source !== 'bitcoin' && !position.closed) {
      issues.push({ path: `positions.${position.id}.source`, message: 'Close existing manual positions before enabling Bitcoin sync' });
    }
    if (account && ((position.source === 'binance' && account.kind !== 'exchange')
      || (!position.closed && (account.source === 'binance') !== (position.source === 'binance')))) {
      issues.push({ path: `positions.${position.id}.source`, message: 'Close existing manual positions before enabling Binance sync' });
    }
    if (account && ((position.source === 'ownit' && account.kind !== 'a2dao')
      || (account.source === 'ownit' && position.source !== 'ownit' && !position.closed))) {
      issues.push({ path: `positions.${position.id}.source`, message: 'OwnIt sync owns the current positions of this A2DAO account' });
    }
    if (position.source === 'bitcoin') {
      if (bitcoinPositions.has(position.accountId)) {
        issues.push({ path: `positions.${position.id}.accountId`, message: 'A Bitcoin wallet has one synced balance' });
      }
      bitcoinPositions.add(position.accountId);
    }
    if (!account || account.ownerId !== position.ownerId) issues.push({ path: `positions.${position.id}.accountId`, message: 'Position account is missing or belongs to a different owner' });
  }
  for (const observation of data.observations) {
    const account = data.accounts.find(item => item.id === observation.accountId);
    const position = observation.positionId === null ? null : data.positions.find(item => item.id === observation.positionId);
    // A Bitcoin scan records where the balance was observed. A later manual transfer cannot rewrite that history.
    const pastScan = observation.source === 'bitcoin' && account?.kind === 'bitcoin' && account.observationId !== observation.id
      && position?.source === 'manual' && position.observationId !== observation.id;
    if (!account || account.ownerId !== observation.ownerId || (observation.positionId && (!position || position.ownerId !== observation.ownerId || (position.accountId !== observation.accountId && !pastScan)))) {
      issues.push({ path: `observations.${observation.id}`, message: 'Invalid observation relationship or owner' });
    }
  }
  for (const quote of data.quotes) {
    if (!isDecimal(quote.price) || (quote.kind === 'fx' && new Decimal(quote.price).lte(0))) issues.push({ path: `quotes.${quote.id}.price`, message: 'Invalid source quote' });
    if (!isCurrencyCode(quote.currency) || !isIsoDate(quote.observedAt) || !isIsoDate(quote.fetchedAt)) issues.push({ path: `quotes.${quote.id}`, message: 'Invalid source quote currency or dates' });
    if (quote.kind === 'fx' && quote.instrumentId !== null) issues.push({ path: `quotes.${quote.id}.instrumentId`, message: 'FX quotes must not refer to an instrument' });
    if (quote.instrumentId !== null && !data.instruments.some(item => item.id === quote.instrumentId)) issues.push({ path: `quotes.${quote.id}.instrumentId`, message: 'Unknown quoted instrument' });
  }
  return issues;
}
