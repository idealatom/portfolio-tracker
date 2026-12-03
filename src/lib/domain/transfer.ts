import { isTransferNote } from './holding-history.ts';
import { normalizeJurisdiction } from './jurisdictions.ts';
import { BITCOIN_FORMATS } from './bitcoin.ts';
import { isCurrencyCode } from '../catalog.ts';
import { CURRENCY_FORMATS, Decimal, NUMBER_FORMATS } from './decimal.ts';
import { instrumentIdentity, isDecimal, isIsoDate, isIsoDay, isYahooListing, validatePortfolio, validatePosition } from './validation.ts';
import { compositionKey, evaluatePortfolio } from './valuation.ts';
import { newInstrument, newPosition } from './records.ts';
import { ACCOUNT_KINDS, ASSET_CLASSES, ASSET_TYPES, BALANCE_SOURCES, PRICE_REMINDERS, VALUATION_MODES } from './types.ts';
import type { Instrument, PortfolioData, PortfolioExport, Position, ValidationIssue } from './types.ts';

const assetTypes = ASSET_TYPES.join('|');
const accountKinds = ACCOUNT_KINDS.join('|');
const balanceSources = BALANCE_SOURCES.join('|');
const precisionFields = { precision: '~rounded|exact|less_than', roundingErrorUsd: '~?decimal' };
const balanceProofFields = {
    chainId: '1|10', address: 'evmAddress', contractAddress: '?evmAddress', blockNumber: 'integer', blockHash: 'fingerprint',
    previousQuantity: '?decimal', sourceQuantity: '~?decimal', previousValueUsd: 'decimal', debankObservationId: 'id'
};
const schemas: Record<string, Record<string, string>> = {
  walletTransfers: { accountId:'id', walletAddress:'address', chainId:'1|10', txHash:'fingerprint', blockHash:'fingerprint',
    blockNumber:'integer', logIndex:'integer', at:'date', tokenId:'address', from:'address', to:'address', symbol:'text',
    rawQuantity:'unsignedInteger', quantity:'?decimal' },
  tokenTransfers: { chainId: '1|10', contractAddress: 'address', transactionHash: 'fingerprint', logIndex: 'integer', direction: 'sent|received|self', counterparty: 'address', quantity: 'decimal' },
  holdingHistory: { positionId: 'id', at: 'date', source: 'manual|blockscout|bitcoin', quantity: 'decimal', unitPriceUsd: '?decimal', valueUsd: '~?signed' },
  accounts: {
    id: 'id', ownerId: 'id', name: 'id', kind: accountKinds, address: '?text', valuationMode: 'detailed|account_total',
    source: balanceSources, totalValueUsd: '?signed', totalObservedAt: '?date', unverifiedZeroAt: '~date', observationId: '?id',
    bitcoinXpub: '~text', bitcoinScanMode: `~auto|${BITCOIN_FORMATS.join('|')}`, binanceUid: '~id', romansonLogin: '~id',
    detailComplete: 'boolean', stale: 'boolean', archived: 'boolean', version: 'integer', jurisdiction: '~text', websiteUrl: '~?url'
  },
  instruments: {
    id: 'id', assetType: assetTypes, name: 'id', symbol: 'text', currency: 'currency', quoteUnitFactor: 'decimal',
    provider: '?text', providerId: '?text', exchange: '?text', isin: '?text', chainId: '?text', contractAddress: '?text',
    native: 'boolean', iconUrl: '?url'
  },
  positions: {
    id: 'id', ownerId: 'id', accountId: 'id', instrumentId: '?id', name: 'id', assetType: assetTypes,
    kind: 'standard|bank_deposit|defi', direction: 'asset|liability', quantity: '?decimal',
    valuationMode: VALUATION_MODES.join('|'), currency: 'currency', manualUnitPrice: '?decimal',
    manualTotalValue: '?signed', chainId: '?text', protocol: '?text', pool: '?text', observedAt: 'date',
    priceObservedAt: '?date', observationId: '?id', source: balanceSources, stale: 'boolean', note: 'text',
    unlockAt: '?date', locked: '~boolean', entryPrice: '~decimal', feePercent: '~decimal', profitFeePercent: '~decimal', withdrawalRestriction: 'text', closed: 'boolean', version: 'integer', iconUrl: '~?url', protocolIconUrl: '~?url', jurisdiction: '~text', websiteUrl: '~?url',
    sourceValueUsd: '~decimal', priceReminder: `~${PRICE_REMINDERS.join('|')}`
  },
  quotes: {
    id: 'id', instrumentId: '?id', currency: 'currency', price: 'decimal', kind: 'realtime|delayed|close|fx',
    source: 'id', observedAt: 'date', fetchedAt: 'date', dataDate: '?day', stale: 'boolean'
  },
  observations: {
    id: 'id', ownerId: 'id', accountId: 'id', positionId: '?id', source: balanceSources, observedAt: 'date',
    fetchedAt: 'date', sourceAge: '?text', parserVersion: 'id', totalValueUsd: '?signed', detailComplete: 'boolean',
    bitcoinFormats: '~bitcoinFormats', ...precisionFields
  },
  snapshots: {
    id: 'id', ownerId: 'id', timestamp: 'date', reason: 'manual|refresh|daily|archive|import|mode_change',
    idempotencyKey: 'id', calculationVersion: 'id', carryOnly: 'boolean', detailed: 'boolean', valueUsd: 'signed',
    quality: 'complete|mixed|partial', valuedCount: 'integer', totalCount: 'integer', assetsUsd: 'decimal',
    liabilitiesUsd: 'decimal', compositionKey: 'fingerprint', latestObservedAt: '?date', observationFingerprint: '~fingerprint',
    ...precisionFields
  },
  items: {
    availability: '~available|locked|unknown',
    key: 'id', accountId: 'id', accountName: 'id', accountKind: accountKinds, positionId: '?id', instrumentId: '?id', instrumentKey: '?text',
    name: 'id', assetType: assetTypes, category: `${assetTypes}|deposits|unallocated`, assetClass: `~${ASSET_CLASSES.join('|')}`, kind: 'position|account_total|unallocated',
    direction: 'asset|liability', chainId: '?text', protocol: '?text', valueUsd: '?signed', quantity: '?decimal',
    unitPrice: '?decimal', quoteUnitFactor: '?decimal', fxRate: '?decimal', currency: 'currency',
    includedInTotal: 'boolean', includedInAllocation: 'boolean', observedAt: '?date', priceObservedAt: '?date',
    priceKind: 'realtime|delayed|close|fx|manual|missing', source: 'manual|debank|market', stale: 'boolean', staleFxOnly: '~boolean', staleSyncedAmount: '~boolean', fxObservedAt: '~?date', fxDataDate: '~?day',
    ...precisionFields
  },
  settings: { timezone: 'timezone', timeFormat: '~12h|24h', numberFormat: `~${NUMBER_FORMATS.join('|')}`, currencyFormat: `~${CURRENCY_FORMATS.join('|')}`, observationStartedAt: '?date' },
  bridgeSettlement: {
    initiationTransactionHash: '~fingerprint',
    transactionHash: 'fingerprint', withdrawalHash: 'fingerprint', blockNumber: 'integer', blockHash: 'fingerprint',
    contractAddress: 'evmAddress', address: 'evmAddress', paidQuantity: 'decimal', previousQuantity: 'decimal',
    previousValueUsd: 'decimal', debankObservationId: 'id'
  },
  onchainZero: balanceProofFields,
  onchainBalance: { ...balanceProofFields, quantity: 'decimal' },
  breakdown: { supplyUsd: '?decimal', debtUsd: '?decimal', rewardsUsd: '?decimal' },
  groups: { key: 'id', label: 'text', valueUsd: 'signed', sharePercent: '?decimal', missingCount: 'integer', ...precisionFields }
};

// The same field allowlist validates input and prevents accidental secret fields in exports.
function cleanRecord(value: unknown, schema: string, path: string, issues?: ValidationIssue[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    issues?.push({ path, message: 'Expected an object.' });
    return {};
  }
  const source = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const [field, descriptor] of Object.entries(schemas[schema])) {
    const current = source[field];
    if (descriptor.startsWith('~') && current === undefined) continue;
    const rule = descriptor.replace(/^~/, '');
    result[field] = current;
    if (!issues) continue;
    const nullable = rule.startsWith('?');
    if (nullable && current === null) continue;
    const type = nullable ? rule.slice(1) : rule;
    let valid = false;
    if (type === 'boolean') valid = typeof current === 'boolean';
    else if (type === 'bitcoinFormats') valid = Array.isArray(current) && current.length <= BITCOIN_FORMATS.length && current.every(format => BITCOIN_FORMATS.includes(format));
    else if (type === 'integer') valid = Number.isSafeInteger(current) && Number(current) >= 0;
    else if (type === 'decimal' || type === 'signed') valid = isDecimal(current, type === 'signed');
    else if (type === 'unsignedInteger') valid = typeof current === 'string' && /^(0|[1-9]\d{0,77})$/.test(current);
    else if (type === 'address') valid = typeof current === 'string' && /^0x[\da-f]{40}$/i.test(current);
    else if (type === 'fingerprint') valid = typeof current === 'string' && /^0x[\da-f]{64}$/.test(current);
    else if (type === 'evmAddress') valid = typeof current === 'string' && /^0x[\da-f]{40}$/i.test(current);
    else if (type === 'date') valid = isIsoDate(current);
    else if (type === 'day') valid = isIsoDay(current);
    else if (type === 'currency') valid = typeof current === 'string' && isCurrencyCode(current);
    else if (type === 'timezone') {
      try { valid = typeof current === 'string' && !!new Intl.DateTimeFormat('en', { timeZone: current }); } catch { valid = false; }
    } else if (type === 'url') {
      try { valid = typeof current === 'string' && new URL(current).protocol === 'https:'; } catch { valid = false; }
    } else if (typeof current === 'string') {
      valid = type === 'text' || (type === 'id' ? current.trim().length > 0 : type.split('|').includes(current));
    }
    if (!valid) issues.push({ path: `${path}.${field}`, message: `Invalid ${field}.` });
  }
  if (schema === 'tokenTransfers' && source.ownerNote !== undefined) {
    if (isTransferNote(source.ownerNote)) result.ownerNote = source.ownerNote;
    else issues?.push({ path: path + '.ownerNote', message: 'Invalid owner note or related transaction.' });
  }
  if (schema === 'holdingHistory' && source.transfers !== undefined) {
    if (source.source !== 'blockscout' || !Array.isArray(source.transfers) || source.transfers.length > 1000)
      issues?.push({ path: path + '.transfers', message: 'Expected ERC-20 transfer records.' });
    else result.transfers = source.transfers.map((transfer, index) => cleanRecord(transfer, 'tokenTransfers', path + '.transfers.' + index, issues));
  }
  if (schema === 'observations' && source.bridgeSettlement !== undefined) {
    result.bridgeSettlement = cleanRecord(source.bridgeSettlement, 'bridgeSettlement', `${path}.bridgeSettlement`, issues);
  }
  if (schema === 'observations' && source.onchainBalance !== undefined) {
    result.onchainBalance = cleanRecord(source.onchainBalance, 'onchainBalance', `${path}.onchainBalance`, issues);
  }
  if (schema === 'observations' && source.onchainZero !== undefined) {
    result.onchainZero = cleanRecord(source.onchainZero, 'onchainZero', `${path}.onchainZero`, issues);
  }
  if (schema === 'positions') {
    if (source.privateInstrument !== undefined) result.privateInstrument = cleanRecord(source.privateInstrument, 'instruments', `${path}.privateInstrument`, issues);
    if (source.breakdown !== undefined) result.breakdown = cleanRecord(source.breakdown, 'breakdown', `${path}.breakdown`, issues);
  }
  if (schema === 'snapshots') {
    if (!Array.isArray(source.items)) issues?.push({ path: `${path}.items`, message: 'Expected snapshot items.' });
    result.items = Array.isArray(source.items) ? source.items.map((item, index) => cleanRecord(item, 'items', `${path}.items.${index}`, issues)) : [];
    if (source.summaries !== undefined) {
      const summaries = source.summaries as Record<string, unknown> | null;
      result.summaries = Object.fromEntries(['accounts', 'categories'].map((field) => {
        const values = summaries && typeof summaries === 'object' ? summaries[field] : null;
        if (!Array.isArray(values)) issues?.push({ path: `${path}.summaries.${field}`, message: 'Expected summary groups.' });
        return [field, Array.isArray(values) ? values.map((value, index) => cleanRecord(value, 'groups', `${path}.summaries.${field}.${index}`, issues)) : []];
      }));
    }
  }
  return result;
}

// Decimal keeps 80 significant digits, so the same values added in another order can differ in the last
// digit. Recomputed totals only need to agree far below a cent; anything larger is a real disagreement.
const roundingToleranceUsd = new Decimal('1e-30');
const agrees = (sum: InstanceType<typeof Decimal>, total: string) => sum.minus(total).abs().lte(roundingToleranceUsd);

export function validateImport(input: unknown): { data: PortfolioExport | null; issues: ValidationIssue[] } {
  const issues: ValidationIssue[] = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { data: null, issues: [{ path: '', message: 'Expected a portfolio export object.' }] };
  const source = input as Record<string, unknown>;
  if (source.schemaVersion !== 1) issues.push({ path: 'schemaVersion', message: 'Unsupported export schema version.' });
  if (!isIsoDate(source.exportedAt)) issues.push({ path: 'exportedAt', message: 'Expected an ISO timestamp with an offset.' });
  const result: Record<string, unknown> = { schemaVersion: 1, exportedAt: source.exportedAt };
  for (const field of ['accounts', 'positions', 'instruments', 'quotes', 'observations', 'snapshots']) {
    if (!Array.isArray(source[field])) {
      issues.push({ path: field, message: 'Expected an array.' });
      continue;
    }
    result[field] = source[field].map((row, index) => cleanRecord(row, field, `${field}.${index}`, issues));
  }
  if (source.walletTransfers !== undefined) {
    if (Array.isArray(source.walletTransfers)) result.walletTransfers = source.walletTransfers.map((row,i) => cleanRecord(row,'walletTransfers',`walletTransfers.${i}`,issues));
    else issues.push({path:'walletTransfers',message:'Expected an array of wallet transfers.'});
  }
  if (source.holdingHistory !== undefined) {
    if (Array.isArray(source.holdingHistory)) result.holdingHistory = source.holdingHistory.map((row, i) => cleanRecord(row, 'holdingHistory', `holdingHistory.${i}`, issues));
    else issues.push({ path: 'holdingHistory', message: 'Expected an array of dated balances.' });
  }
  result.settings = cleanRecord(source.settings, 'settings', 'settings', issues);
  if (issues.length) return { data: null, issues };
  const data = result as unknown as PortfolioExport;
  const owners = new Set([...data.accounts, ...data.positions, ...data.observations, ...data.snapshots].map((row) => row.ownerId));
  if (owners.size > 1) issues.push({ path: 'ownerId', message: 'An export must contain exactly one owner.' });
  for (const field of ['accounts', 'positions', 'instruments', 'quotes', 'observations', 'snapshots'] as const) {
    const ids = new Set<string>();
    data[field].forEach((row, index) => {
      if (ids.has(row.id)) issues.push({ path: `${field}.${index}.id`, message: 'Duplicate identifier.' });
      ids.add(row.id);
    });
  }
  const walletIds = new Set(data.accounts.filter(row => row.kind === 'evm').map(row => row.id));
  const journalKeys = new Set<string>();
  for (const [i,row] of (data.walletTransfers ?? []).entries()) {
    const key = [row.accountId,row.walletAddress,row.chainId,row.txHash,row.logIndex].join('/');
    if (!walletIds.has(row.accountId) || (row.walletAddress !== row.from && row.walletAddress !== row.to) || journalKeys.has(key)
      || row.symbol.length > 40 || Date.parse(row.at) > Date.now()) issues.push({path:`walletTransfers.${i}`,message:'Invalid or duplicate wallet transfer.'});
    journalKeys.add(key);
  }
  const positionIds = new Set(data.positions.map(row => row.id));
  const balanceKeys = new Set<string>();
  const transferKeys = new Set<string>();
  for (const [index, point] of (data.holdingHistory ?? []).entries()) {
    const path = `holdingHistory.${index}`;
    if (point.valueUsd != null) {
      const amount = new Decimal(point.quantity);
      if ((!amount.isZero() && point.unitPriceUsd === null) || !new Decimal(point.valueUsd).abs().eq(amount.times(point.unitPriceUsd ?? 0))) {
        issues.push({ path, message: 'Historical value must agree with its saved quantity and USD price.' });
      }
    }
    for (const transfer of point.transfers ?? []) {
      const transferKey = JSON.stringify([point.positionId, transfer.chainId, transfer.transactionHash, transfer.logIndex]);
      if (transferKeys.has(transferKey)) issues.push({ path, message: 'Duplicate transfer log.' });
      transferKeys.add(transferKey);
    }
    if (!positionIds.has(point.positionId)) issues.push({ path, message: 'Unknown historical position.' });
    const key = JSON.stringify([point.positionId, Date.parse(point.at), point.source]);
    if (balanceKeys.has(key)) issues.push({ path, message: 'Duplicate historical balance.' });
    balanceKeys.add(key);
    if (Date.parse(point.at) > Date.now()) issues.push({ path, message: 'Historical balances must be dated in the past.' });
  }
  data.instruments.forEach((row, index) => {
    if (row.provider === 'yahoo' && !isYahooListing(row)) issues.push({ path: `instruments.${index}`, message: 'The Yahoo listing must identify the same stock or fund ticker.' });
  });
  issues.push(...validatePortfolio(data));
  const observations = new Map(data.observations.map((row) => [row.id, row]));
  for (const row of data.observations) {
    const proof = row.bridgeSettlement ?? row.onchainZero ?? row.onchainBalance;
    if (!proof) continue;
    const reference = observations.get(proof.debankObservationId);
    const account = data.accounts.find(account => account.id === row.accountId);
    if ([row.bridgeSettlement, row.onchainBalance, row.onchainZero].filter(Boolean).length !== 1 || row.positionId === null || row.source !== 'debank'
      || (row.onchainBalance ? !isDecimal(row.onchainBalance.quantity) || !new Decimal(row.onchainBalance.quantity).gt(0) : row.totalValueUsd !== '0')
      || reference?.accountId !== row.accountId || reference.source !== 'debank' || reference.positionId !== null
      || account?.address?.toLowerCase() !== proof.address.toLowerCase()) {
      issues.push({ path: `observations.${row.id}.${row.bridgeSettlement ? 'bridgeSettlement' : row.onchainBalance ? 'onchainBalance' : 'onchainZero'}`, message: 'The on-chain check must identify its wallet, position and original DeBank total.' });
    }
  }
  for (const [field, rows] of Object.entries({ accounts: data.accounts, positions: data.positions })) {
    rows.forEach((row, index) => {
      const observation = row.observationId ? observations.get(row.observationId) : undefined;
      if (row.observationId && !observation) issues.push({ path: `${field}.${index}.observationId`, message: 'Unknown observation.' });
      if (observation && observation.accountId !== ('accountId' in row ? row.accountId : row.id)) issues.push({ path: `${field}.${index}.observationId`, message: 'The observation belongs to another account.' });
    });
  }
  data.quotes.forEach((row, index) => {
    if (row.kind !== 'fx' && row.instrumentId === null) issues.push({ path: `quotes.${index}.instrumentId`, message: 'Market quotes must identify an instrument.' });
  });
  // History may name accounts and positions that were deleted later: their items keep the values they recorded.
  data.snapshots.forEach((snapshot, index) => {
    if (snapshot.valuedCount > snapshot.totalCount) issues.push({ path: `snapshots.${index}.valuedCount`, message: 'Valued count exceeds total count.' });
    if (!agrees(new Decimal(snapshot.assetsUsd).minus(snapshot.liabilitiesUsd), snapshot.valueUsd)) issues.push({ path: `snapshots.${index}.valueUsd`, message: 'Historical assets, liabilities and net value do not agree.' });
    if (snapshot.summaries) {
      for (const field of ['accounts', 'categories'] as const) {
        const groups = snapshot.summaries[field];
        const path = `snapshots.${index}.summaries.${field}`;
        if (new Set(groups.map((group) => group.key)).size !== groups.length) issues.push({ path, message: 'Duplicate summary group key.' });
        if (snapshot.quality !== 'partial' && !agrees(groups.reduce((sum, group) => sum.plus(group.valueUsd), new Decimal(0)), snapshot.valueUsd)) issues.push({ path, message: 'Historical summaries do not agree with the snapshot total.' });
      }
    }
    if (snapshot.detailed) {
      const included = snapshot.items.filter((item) => item.includedInTotal);
      const valued = included.filter((item) => item.valueUsd !== null);
      const total = valued.reduce((sum, item) => sum.plus(item.valueUsd!), new Decimal(0));
      if (!agrees(total, snapshot.valueUsd) || included.length !== snapshot.totalCount || valued.length !== snapshot.valuedCount) issues.push({ path: `snapshots.${index}.items`, message: 'Historical items do not agree with the snapshot totals.' });
      const assets = valued.reduce((sum, item) => new Decimal(item.valueUsd!).gte(0) ? sum.plus(item.valueUsd!) : sum, new Decimal(0));
      if (!agrees(assets, snapshot.assetsUsd) || compositionKey(included) !== snapshot.compositionKey) issues.push({ path: `snapshots.${index}.compositionKey`, message: 'Historical composition does not agree with the items.' });
      const quality = valued.length !== included.length ? 'partial' : included.some((item) => item.stale) ? 'mixed' : 'complete';
      if (quality !== snapshot.quality) issues.push({ path: `snapshots.${index}.quality`, message: 'Historical quality does not agree with the items.' });
    }
  });
  return { data: issues.length ? null : data, issues };
}

export function previewImport(input: unknown) {
  const { data, issues } = validateImport(input);
  return { valid: !!data, issues, accounts: data?.accounts.length ?? 0, positions: data?.positions.length ?? 0, snapshots: data?.snapshots.length ?? 0 };
}

export function exportPortfolioJson(data: PortfolioData, ownerId: string, exportedAt = new Date().toISOString()): string {
  const accounts = data.accounts.filter((row) => row.ownerId === ownerId);
  const accountIds = new Set(accounts.map((row) => row.id));
  const positions = data.positions.filter((row) => row.ownerId === ownerId && accountIds.has(row.accountId));
  const positionIds = new Set(positions.map((row) => row.id));
  const snapshots = data.snapshots.filter((row) => row.ownerId === ownerId);
  const instrumentIds = new Set([...positions.map((row) => row.instrumentId), ...snapshots.flatMap((row) => row.items.map((item) => item.instrumentId))]);
  const observations = data.observations.filter((row) => row.ownerId === ownerId && accountIds.has(row.accountId) && (row.positionId === null || positionIds.has(row.positionId)));
  const scoped = {
    accounts, positions, snapshots, observations,
    ...(data.walletTransfers?.length ? { walletTransfers:data.walletTransfers.filter(row => accountIds.has(row.accountId)) } : {}),
    ...(data.holdingHistory?.length ? { holdingHistory: data.holdingHistory.filter(row => positionIds.has(row.positionId)) } : {}),
    instruments: data.instruments.filter((row) => instrumentIds.has(row.id)),
    quotes: data.quotes.filter((row) => row.kind === 'fx' || instrumentIds.has(row.instrumentId))
  };
  return JSON.stringify({
    schemaVersion: 1, exportedAt,
    ...Object.fromEntries(Object.entries(scoped).map(([field, rows]) => [field, rows.map((row) => cleanRecord(row, field, field))])),
    settings: cleanRecord(data.settings, 'settings', 'settings')
  });
}

export function remapImport(data: PortfolioExport, ownerId: string, idFactory: () => string, existingInstruments: Instrument[] = []): PortfolioData {
  const result = structuredClone(data);
  const ids = new Map<string, string>();
  const mapped = (id: string): string => {
    if (!ids.has(id)) ids.set(id, idFactory());
    return ids.get(id)!;
  };
  const reference = (id: string | null) => id === null ? null : mapped(id);
  const identity = (value: string | null) => value?.startsWith('other:') ? `other:${mapped(value.slice(6))}` : value;
  const key = (value: string) => {
    const separator = value.indexOf(':');
    return separator < 0 ? mapped(value) : `${value.slice(0, separator)}:${mapped(value.slice(separator + 1))}`;
  };
  for (const row of [...result.accounts, ...result.positions, ...result.observations, ...result.snapshots]) {
    row.id = mapped(row.id);
    row.ownerId = ownerId;
  }
  const existing = new Map(existingInstruments.map(row => [row.id, row]));
  const instrumentIds = new Map(result.instruments.map(row => {
    const id = row.id;
    const known = existing.get(id);
    if (!known || id !== `yahoo:${row.symbol}` || !isYahooListing(row) || !isYahooListing(known) || instrumentIdentity(known) !== instrumentIdentity(row)) row.id = mapped(id);
    return [id, row.id];
  }));
  const instrumentRef = (id: string | null) => id === null ? null : instrumentIds.get(id) ?? mapped(id);
  result.accounts.forEach((row) => { row.observationId = reference(row.observationId); row.version = 1; });
  result.positions.forEach((row) => {
    row.accountId = mapped(row.accountId);
    row.instrumentId = instrumentRef(row.instrumentId);
    row.observationId = reference(row.observationId);
    row.version = 1;
    if (row.privateInstrument) row.privateInstrument.id = mapped(row.privateInstrument.id);
  });
  result.walletTransfers?.forEach(row => { row.accountId = mapped(row.accountId); });
  result.holdingHistory?.forEach(row => { row.positionId = mapped(row.positionId); });
  result.observations.forEach((row) => {
    row.accountId = mapped(row.accountId);
    row.positionId = reference(row.positionId);
    if (row.bridgeSettlement) row.bridgeSettlement.debankObservationId = mapped(row.bridgeSettlement.debankObservationId);
    if (row.onchainBalance) row.onchainBalance.debankObservationId = mapped(row.onchainBalance.debankObservationId);
    if (row.onchainZero) row.onchainZero.debankObservationId = mapped(row.onchainZero.debankObservationId);
  });
  const compositions = new Map([[evaluatePortfolio(data).compositionKey, evaluatePortfolio(result).compositionKey]]);
  result.snapshots.forEach((row) => {
    row.idempotencyKey = `import:${row.id}`;
    delete row.observationFingerprint;
    row.summaries?.accounts.forEach((group) => { group.key = mapped(group.key); });
    row.items.forEach((item) => {
      item.key = key(item.key);
      item.accountId = mapped(item.accountId);
      item.positionId = reference(item.positionId);
      item.instrumentId = instrumentRef(item.instrumentId);
      item.instrumentKey = identity(item.instrumentKey);
    });
    if (row.detailed) {
      const previous = row.compositionKey;
      row.compositionKey = compositionKey(row.items);
      compositions.set(previous, row.compositionKey);
    }
  });
  result.snapshots.forEach((row) => {
    // Compact-only historical compositions cannot be reconstructed from current positions.
    if (!row.detailed) row.compositionKey = compositions.get(row.compositionKey) ?? row.compositionKey;
  });
  // Restored snapshots contain their historical prices; imported quotes never become live quotes.
  const { schemaVersion: _schemaVersion, exportedAt: _exportedAt, ...portfolio } = result;
  return { ...portfolio, quotes: [] };
}

export const optionalCsvColumns = ['asset_name', 'entry_price', 'fee_percent', 'profit_fee_percent', 'locked', 'unlock_at', 'withdrawal_restriction', 'jurisdiction', 'price_reminder'];
export const csvColumns = ['account_name', 'account_kind', 'asset_type', 'asset_id', 'symbol', 'exchange', 'currency', 'quantity', 'valuation_mode', 'unit_price', 'total_value', 'direction', 'chain_id', 'contract_address', 'protocol', 'observed_at', 'note', ...optionalCsvColumns];

export function positionsToCsv(data: PortfolioData): string {
  const rows = data.positions.filter((position) => !position.closed && position.source === 'manual' && data.accounts.some((account) => account.id === position.accountId && !account.archived)).map((position) => {
    const account = data.accounts.find((row) => row.id === position.accountId);
    const instrument = position.privateInstrument ?? data.instruments.find((row) => row.id === position.instrumentId);
    return [account?.name, account?.kind, position.assetType, position.instrumentId, instrument?.symbol, instrument?.exchange,
      position.currency, position.quantity, position.valuationMode, position.manualUnitPrice, position.manualTotalValue,
      position.direction, instrument?.chainId ?? position.chainId, instrument?.contractAddress, position.protocol, position.observedAt, position.note,
      position.name, position.entryPrice, position.feePercent, position.profitFeePercent, position.locked?.toString(), position.unlockAt, position.withdrawalRestriction, position.jurisdiction, position.priceReminder];
  });
  return [csvColumns, ...rows].map((row) => row.map((value, index) => {
    let text = value ?? '';
    const numeric = ['quantity', 'unit_price', 'total_value'].includes(csvColumns[index]) && isDecimal(text, true);
    if (!numeric && /^\s*[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return `"${text.replaceAll('"', '""')}"`;
  }).join(',')).join('\r\n');
}

export function parsePositionCsv(text: string, data: PortfolioData, timezone?: string): { positions: Position[]; issues: ValidationIssue[]; duplicates: string[] } {
  const issues: ValidationIssue[] = [];
  const positions: Position[] = [];
  const duplicates: string[] = [];
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false, endedQuote = false;
  const input = text.replace(/^\uFEFF/, '');
  for (let index = 0; index <= input.length; index++) {
    const char = input[index];
    if (quoted) {
      if (char === '"' && input[index + 1] === '"') { cell += '"'; index++; }
      else if (char === '"') { quoted = false; endedQuote = true; }
      else if (char === undefined) issues.push({ path: `rows.${rows.length + 1}`, message: 'Unterminated quoted cell.' });
      else cell += char;
    } else if (char === ',' || char === '\r' || char === '\n' || char === undefined) {
      row.push(cell); cell = ''; endedQuote = false;
      if (char !== ',') {
        if (row.some((value) => value !== '')) rows.push(row);
        row = [];
        if (char === '\r' && input[index + 1] === '\n') index++;
      }
    } else if (char === '"' && !cell && !endedQuote) quoted = true;
    else {
      if (endedQuote || char === '"') issues.push({ path: `rows.${rows.length + 1}`, message: 'Unexpected text after a quoted cell.' });
      cell += char;
    }
  }
  const columns = rows.shift()?.map((value) => value.trim()) ?? [];
  for (const field of csvColumns) if (!optionalCsvColumns.includes(field) && !columns.includes(field)) issues.push({ path: 'header', message: `Missing column: ${field}.` });
  for (const field of columns) if (!csvColumns.includes(field)) issues.push({ path: 'header', message: `Unknown column: ${field}.` });
  if (new Set(columns).size !== columns.length) issues.push({ path: 'header', message: 'Duplicate CSV columns.' });
  if (issues.length) return { positions, issues, duplicates };
  let formatter: Intl.DateTimeFormat | undefined;
  if (timezone) {
    try { formatter = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }); }
    catch { return { positions, issues: [{ path: 'timezone', message: 'Invalid timezone.' }], duplicates }; }
  }
  rows.forEach((values, index) => {
    const path = `rows.${index + 2}`;
    const start = issues.length;
    if (values.length !== columns.length) { issues.push({ path, message: 'Column count does not match the header.' }); return; }
    const item = Object.fromEntries(columns.map((column, columnIndex) => [column, values[columnIndex]]));
    const account = data.accounts.filter((candidate) => candidate.name === item.account_name && candidate.kind === item.account_kind && !candidate.archived);
    if (account.length !== 1) { issues.push({ path, message: 'Choose one existing, active account by name and kind.' }); return; }
    if (account[0].source === 'bitcoin' || account[0].source === 'binance' || account[0].source === 'romanson') {
      issues.push({ path, message: 'This account’s balances are updated by sync.' }); return;
    }
    let observedAt = item.observed_at;
    if (!/[zZ]|[+-]\d{2}:\d{2}$/.test(observedAt)) {
      if (formatter && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(observedAt)) observedAt += ':00';
      if (!formatter) issues.push({ path: `${path}.observed_at`, message: 'Choose a timezone or provide a date with an explicit offset.' });
      else if (!isIsoDate(`${observedAt}Z`)) issues.push({ path: `${path}.observed_at`, message: 'Invalid ISO date.' });
      else {
        const naive = new Date(`${observedAt}Z`);
        const wallTime = naive.toISOString().slice(0, 19).replace('T', ' ');
        const offsets = new Set<number>();
        for (const shift of [-36, 0, 36]) {
          const sample = new Date(naive.getTime() + shift * 3_600_000);
          offsets.add(new Date(`${formatter.format(sample).replace(' ', 'T')}Z`).getTime() - sample.getTime() + sample.getUTCMilliseconds());
        }
        const matches = [...offsets].map((offset) => new Date(naive.getTime() - offset)).filter((candidate) => formatter!.format(candidate) === wallTime);
        if (matches.length === 1) observedAt = matches[0].toISOString();
        else issues.push({ path: `${path}.observed_at`, message: 'Ambiguous or nonexistent local time; provide an explicit offset.' });
      }
    } else if (!isIsoDate(observedAt)) issues.push({ path: `${path}.observed_at`, message: 'Invalid ISO date.' });
    const selected = item.asset_id ? data.instruments.find((instrument) => instrument.id === item.asset_id) : undefined;
    if (item.asset_id && !selected) issues.push({ path: `${path}.asset_id`, message: 'Unknown instrument identifier.' });
    let privateInstrument: Instrument | undefined;
    if (!selected && !item.asset_id && (item.contract_address || item.exchange)) {
      if (item.asset_type === 'crypto' && (!item.chain_id || !/^0x[\da-fA-F]{40}$/.test(item.contract_address))) issues.push({ path: `${path}.contract_address`, message: 'A token requires a chain and valid contract address.' });
      else if (item.asset_type === 'crypto' || ['equity', 'fund'].includes(item.asset_type)) {
        privateInstrument = newInstrument({ id: `csv:${item.chain_id || item.exchange}:${item.contract_address || item.symbol}`, assetType: item.asset_type as Instrument['assetType'], name: item.symbol || item.contract_address, symbol: item.symbol, currency: item.currency, exchange: item.exchange || null, chainId: item.chain_id || null, contractAddress: item.contract_address || null });
      }
    }
    if (selected?.assetType === 'crypto' && selected.contractAddress && (!item.chain_id || !item.contract_address || item.chain_id !== selected.chainId || item.contract_address.toLowerCase() !== selected.contractAddress.toLowerCase())) issues.push({ path: `${path}.contract_address`, message: 'Chain and contract must match the selected token.' });
    if (selected && ((item.symbol && item.symbol !== selected.symbol) || (item.exchange && item.exchange !== selected.exchange))) issues.push({ path: `${path}.asset_id`, message: 'Instrument metadata does not match the selected identifier.' });
    if (!isCurrencyCode(item.currency)) issues.push({ path: `${path}.currency`, message: 'Unknown ISO currency.' });
    if (item.locked && !['true', 'false'].includes(item.locked)) issues.push({ path: `${path}.locked`, message: 'Locked must be true or false.' });
    const position = newPosition({
      id: `csv-row-${index + 2}`, ownerId: account[0].ownerId, accountId: account[0].id, instrumentId: selected?.id ?? null,
      name: item.asset_name || selected?.name || item.symbol || (item.asset_type === 'cash' ? item.currency : 'Imported holding'), assetType: item.asset_type as Position['assetType'],
      kind: item.protocol ? 'defi' : 'standard', direction: item.direction as Position['direction'], quantity: item.quantity || null,
      valuationMode: item.valuation_mode as Position['valuationMode'], currency: item.currency, manualUnitPrice: item.unit_price || null,
      manualTotalValue: item.total_value || null, chainId: item.chain_id || null, protocol: item.protocol || null,
      observedAt, priceObservedAt: item.unit_price ? observedAt : null, note: item.note, unlockAt: item.unlock_at || null,
      withdrawalRestriction: item.withdrawal_restriction || '',
      ...(item.jurisdiction ? { jurisdiction: normalizeJurisdiction(item.jurisdiction) } : {}),
      ...(item.locked ? { locked: item.locked === 'true' } : {}),
      ...(item.entry_price ? { entryPrice: item.entry_price } : {}),
      ...(item.fee_percent ? { feePercent: item.fee_percent } : {}),
      ...(item.profit_fee_percent ? { profitFeePercent: item.profit_fee_percent } : {}),
      ...(item.price_reminder ? { priceReminder: item.price_reminder as Position['priceReminder'] } : {}),
      ...(privateInstrument ? { privateInstrument } : {})
    });
    issues.push(...validatePosition(position, data.instruments).map((issue) => ({ ...issue, path: `${path}.${issue.path}` })));
    if (issues.length !== start) return;
    if ([...data.positions, ...positions].some((existing) => !existing.closed && existing.accountId === position.accountId && existing.instrumentId === position.instrumentId && existing.assetType === position.assetType && existing.currency === position.currency && existing.direction === position.direction && existing.protocol === position.protocol && existing.chainId === position.chainId && existing.privateInstrument?.contractAddress?.toLowerCase() === position.privateInstrument?.contractAddress?.toLowerCase())) duplicates.push(position.id);
    positions.push(position);
  });
  return { positions, issues, duplicates };
}
