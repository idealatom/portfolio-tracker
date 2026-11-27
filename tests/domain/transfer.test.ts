import { describe, expect, it } from 'vitest';
import { exportPortfolioJson, parsePositionCsv, positionsToCsv, remapImport, validateImport } from '../../src/lib/domain/transfer.ts';
import { compositionKey, evaluatePortfolio } from '../../src/lib/domain/valuation.ts';
import type { PortfolioData, PortfolioExport, Snapshot } from '../../src/lib/domain/types.ts';

const now = '2026-10-09T12:00:00.000Z';

function portfolio(): PortfolioData {
  return {
    accounts: [{ id: 'account', ownerId: 'owner', name: 'Main', kind: 'broker', address: null, valuationMode: 'detailed', source: 'manual', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: true, stale: false, archived: false, version: 1 }],
    instruments: [{ id: 'instrument', assetType: 'equity', name: 'Example', symbol: 'EXAMPLE', currency: 'USD', quoteUnitFactor: '1', provider: 'test', providerId: 'EXAMPLE', exchange: 'NYSE', isin: null, chainId: null, contractAddress: null, native: false, iconUrl: null }],
    positions: [{ id: 'position', ownerId: 'owner', accountId: 'account', instrumentId: 'instrument', name: 'Example', assetType: 'equity', kind: 'standard', direction: 'asset', quantity: '2.5', valuationMode: 'manual_price', currency: 'USD', manualUnitPrice: '40', manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: now, priceObservedAt: now, observationId: null, source: 'manual', stale: false, note: 'A note', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1 }],
    quotes: [{ id: 'quote', instrumentId: 'instrument', currency: 'USD', price: '41', kind: 'delayed', source: 'test', observedAt: now, fetchedAt: now, dataDate: null, stale: false }, { id: 'fx', instrumentId: null, currency: 'EUR', price: '1.1', kind: 'fx', source: 'test', observedAt: now, fetchedAt: now, dataDate: '2026-10-09', stale: false }],
    observations: [], snapshots: [], settings: { timezone: 'UTC', observationStartedAt: now }
  };
}

function backup(): PortfolioExport { return { ...portfolio(), schemaVersion: 1, exportedAt: now }; }

function snapshot(): Snapshot {
  const result: Snapshot = { id: 'snapshot', ownerId: 'owner', timestamp: now, reason: 'manual', idempotencyKey: 'request', calculationVersion: '1', carryOnly: false, detailed: true, valueUsd: '100', quality: 'complete', valuedCount: 1, totalCount: 1, assetsUsd: '100', liabilitiesUsd: '0', compositionKey: '', latestObservedAt: now,
    items: [{ key: 'position:position', accountId: 'account', accountName: 'Main', accountKind: 'broker', positionId: 'position', instrumentId: 'instrument', instrumentKey: 'equity:NYSE:EXAMPLE', name: 'Example', assetType: 'equity', category: 'equity', kind: 'position', direction: 'asset', chainId: null, protocol: null, valueUsd: '100', quantity: '2.5', unitPrice: '40', quoteUnitFactor: '1', fxRate: '1', currency: 'USD', includedInTotal: true, includedInAllocation: true, observedAt: now, priceObservedAt: now, priceKind: 'manual', source: 'manual', stale: false }] };
  return { ...result, compositionKey: compositionKey(result.items) };
}

function compactSnapshot(): Snapshot {
  return { ...snapshot(), detailed: false, items: [], observationFingerprint: `0x${'a'.repeat(64)}`, summaries: {
    accounts: [{ key: 'account', label: 'Main', valueUsd: '100', sharePercent: '100', missingCount: 0 }],
    categories: [{ key: 'equity', label: 'Equity', valueUsd: '100', sharePercent: '100', missingCount: 0 }]
  } };
}

const header = 'account_name,account_kind,asset_type,asset_id,symbol,exchange,currency,quantity,valuation_mode,unit_price,total_value,direction,chain_id,contract_address,protocol,observed_at,note';

describe('JSON transfer', () => {
  it('keeps a disabled price reminder through JSON backup and CSV import', () => {
    const data = portfolio();
    data.positions[0].priceReminder = 'never';
    const restored = validateImport(JSON.parse(exportPortfolioJson(data, 'owner', now)));
    expect(restored.issues).toEqual([]);
    expect(restored.data?.positions[0].priceReminder).toBe('never');
    const imported = parsePositionCsv(positionsToCsv(data), data);
    expect(imported.issues).toEqual([]);
    expect(imported.positions[0].priceReminder).toBe('never');
  });

  it('keeps account and position jurisdictions in backups and a position’s own jurisdiction in CSV', () => {
    const data = portfolio();
    data.accounts[0].jurisdiction = 'FR';
    data.positions[0].jurisdiction = 'PT';
    const restored = validateImport(JSON.parse(exportPortfolioJson(data, 'owner', now)));
    expect(restored.issues).toEqual([]);
    expect(restored.data?.accounts[0].jurisdiction).toBe('FR');
    expect(restored.data?.positions[0].jurisdiction).toBe('PT');
    const csv = parsePositionCsv(positionsToCsv(data), data);
    expect(csv.issues).toEqual([]);
    expect(csv.positions[0].jurisdiction).toBe('PT');
    data.positions[0].jurisdiction = 'decentralized';
    expect(parsePositionCsv(positionsToCsv(data), data).positions[0].jurisdiction).toBe('decentralized');
    for (const invalid of ['XX', 'unspecified', null]) {
      (data.positions[0] as { jurisdiction?: unknown }).jurisdiction = invalid;
      expect(validateImport(JSON.parse(exportPortfolioJson(data, 'owner', now))).issues.some(issue => issue.path.endsWith('jurisdiction'))).toBe(true);
    }
  });

  it('round-trips clock preferences and still accepts backups without them', () => {
    const data = portfolio();
    data.settings.timeFormat = '12h';
    expect(validateImport(JSON.parse(exportPortfolioJson(data, 'owner', now))).data?.settings.timeFormat).toBe('12h');
    expect(validateImport(backup()).issues).toEqual([]);
    const invalid = { ...backup(), settings: { ...data.settings, timeFormat: 'bad' } };
    expect(validateImport(invalid).issues).toContainEqual({ path: 'settings.timeFormat', message: 'Invalid timeFormat.' });
  });

  it('round-trips the number style', () => {
    const data = portfolio();
    Object.assign(data.settings, { numberFormat: 'apostrophe_dot', currencyFormat: 'code_before' });
    expect(validateImport(JSON.parse(exportPortfolioJson(data, 'owner', now))).data?.settings).toMatchObject({ numberFormat: 'apostrophe_dot', currencyFormat: 'code_before' });
    const invalid = { ...backup(), settings: { ...data.settings, currencyFormat: 'bad' } };
    expect(validateImport(invalid).issues).toContainEqual({ path: 'settings.currencyFormat', message: 'Invalid currencyFormat.' });
  });
  it('restores a backup from when syncs could pause, with the wallet syncing again', () => {
    const data = portfolio();
    data.accounts.push({ ...data.accounts[0], id: 'wallet', kind: 'evm', source: 'debank', address: `0x${'a'.repeat(40)}` });
    const backup = JSON.parse(exportPortfolioJson(data, 'owner', now));
    backup.accounts[1].syncPaused = true;
    const result = validateImport(backup);
    expect(result.issues).toEqual([]);
    expect(remapImport(result.data!, 'new-owner', () => crypto.randomUUID()).accounts[1]).not.toHaveProperty('syncPaused');
  });

  it('restores history that names an account deleted since', () => {
    const data = { ...portfolio(), snapshots: [snapshot(), { ...compactSnapshot(), id: 'compact' }] };
    data.accounts = [];
    data.positions = [];
    const result = validateImport(JSON.parse(exportPortfolioJson(data, 'owner', now)));
    expect(result.issues).toEqual([]);
    let next = 0;
    const restored = remapImport(result.data!, 'new-owner', () => `id-${++next}`);
    const [detailed, compact] = restored.snapshots;
    expect(detailed.items[0].accountId).not.toBe('account');
    expect(compact.summaries?.accounts[0].key).toBe(detailed.items[0].accountId);
  });
  it('retains position logos through export and import without accepting non-HTTPS images', () => {
    const data = portfolio();
    Object.assign(data.accounts[0], { websiteUrl: 'https://wio.io' });
    Object.assign(data.positions[0], { protocolIconUrl: 'https://static.debank.com/protocol.png' });
    data.positions[0].iconUrl = 'https://static.debank.com/image/project/logo/aave.png';
    const result = validateImport(JSON.parse(exportPortfolioJson(data, 'owner', now)));
    expect(result.issues).toEqual([]);
    expect(result.data?.accounts[0]).toHaveProperty('websiteUrl', 'https://wio.io');
    expect(result.data?.positions[0]).toHaveProperty('protocolIconUrl', 'https://static.debank.com/protocol.png');
    expect(result.data?.positions[0].iconUrl).toBe(data.positions[0].iconUrl);
    const unsafe = backup();
    unsafe.positions[0].iconUrl = 'javascript:alert(1)';
    expect(validateImport(unsafe).issues).toContainEqual({ path: 'positions.0.iconUrl', message: 'Invalid iconUrl.' });
    const website = backup();
    website.positions[0].websiteUrl = 'https://ymtc.com';
    expect(validateImport(website).data?.positions[0].websiteUrl).toBe('https://ymtc.com');
    unsafe.positions[0].websiteUrl = 'data:text/html;base64,PGh0bWw+';
    expect(validateImport(unsafe).issues).toContainEqual({ path: 'positions.0.websiteUrl', message: 'Invalid websiteUrl.' });
  });

  it('validates a complete exported portfolio', () => {
    const result = validateImport(backup());
    expect(result.issues).toEqual([]);
    expect(result.data?.positions[0].manualUnitPrice).toBe('40');
  });

  it.each([null, [], { schemaVersion: 9 }, { ...backup(), positions: null }])('rejects an invalid structure without throwing', (value) => {
    const result = validateImport(value);
    expect(result.data).toBeNull();
    expect(result.issues.length).toBeGreaterThan(0);
  });

  it('rejects invalid decimals, calendar dates and missing relations', () => {
    const data = backup();
    data.positions[0].quantity = '1e9';
    data.positions[0].observedAt = '2026-02-30T12:00:00Z';
    data.positions[0].accountId = 'missing';
    const result = validateImport(data);
    expect(result.data).toBeNull();
    expect(result.issues.map((issue) => issue.path).join(' ')).toMatch(/quantity/);
    expect(result.issues.map((issue) => issue.path).join(' ')).toMatch(/observedAt/);
  });

  it('rejects mixed owners and duplicate IDs', () => {
    const data = backup();
    data.accounts.push({ ...data.accounts[0], ownerId: 'stranger' });
    expect(validateImport(data).data).toBeNull();
  });

  it('exports only the owner and referenced instruments, with no extra secret fields', () => {
    const data = portfolio();
    data.accounts.push({ ...data.accounts[0], id: 'private', ownerId: 'stranger' });
    data.positions.push({ ...data.positions[0], id: 'private-pos', ownerId: 'stranger', accountId: 'private', instrumentId: 'private-asset' });
    data.instruments.push({ ...data.instruments[0], id: 'private-asset', symbol: 'PRIVATE' });
    Object.assign(data.accounts[0], { apiKey: 'secret' });
    Object.assign(data.settings, { invitation: 'secret' });
    const text = exportPortfolioJson(data, 'owner', now);
    const result = JSON.parse(text) as PortfolioExport;
    expect(result.accounts).toHaveLength(1);
    expect(result.positions).toHaveLength(1);
    expect(result.instruments.map((item) => item.id)).toEqual(['instrument']);
    expect(text).not.toContain('secret');
    expect(text).not.toContain('PRIVATE');
    expect(validateImport(result).issues).toEqual([]);
  });

  it('assigns fresh identifiers and current ownership without promoting source or FX quotes', () => {
    const data = backup();
    data.observations.push({ id: 'observation', ownerId: 'owner', accountId: 'account', positionId: 'position', source: 'manual', observedAt: now, fetchedAt: now, sourceAge: null, parserVersion: '1', totalValueUsd: '100', detailComplete: true });
    data.positions[0].observationId = 'observation';
    let sequence = 0;
    const restored = remapImport(data, 'new-owner', () => `fresh-${++sequence}`);
    expect(restored.accounts[0].ownerId).toBe('new-owner');
    expect(restored.positions[0].accountId).toBe(restored.accounts[0].id);
    expect(restored.positions[0].instrumentId).toBe(restored.instruments[0].id);
    expect(restored.positions[0].observationId).toBe(restored.observations[0].id);
    expect(restored.observations[0].positionId).toBe(restored.positions[0].id);
    expect(restored.positions[0].manualUnitPrice).toBe('40');
    expect(restored.quotes).toEqual([]);
    expect(data.positions[0].ownerId).toBe('owner');
  });

  it.each(['equity', 'fund'] as const)('keeps a Yahoo %s linked to live prices across restore', assetType => {
    const data = backup();
    const listing = { ...data.instruments[0], id: 'yahoo:EXAMPLE', provider: 'yahoo', assetType };
    data.instruments = [listing];
    Object.assign(data.positions[0], { instrumentId: listing.id, assetType });
    data.quotes[0].instrumentId = listing.id;
    data.snapshots = [snapshot()];
    data.snapshots[0].items[0].instrumentId = listing.id;
    expect(validateImport(data).issues).toEqual([]);
    for (const existing of [[listing], [], [{ ...listing, exchange: 'LSE' }]]) {
      const restored = remapImport(data, 'new-owner', () => crypto.randomUUID(), existing);
      const id = restored.instruments[0].id;
      if (existing[0] === listing) expect(id).toBe(listing.id);
      else expect(id).toMatch(/^[a-f0-9-]{36}$/);
      expect(restored.positions[0].instrumentId).toBe(id);
      expect(restored.snapshots[0].items[0].instrumentId).toBe(id);
      expect(restored.quotes).toEqual([]);
    }
  });

  it('rejects a backup that associates a Yahoo listing ID with a different ticker', () => {
    const data = backup();
    Object.assign(data.instruments[0], { id: 'yahoo:DIFFERENT', provider: 'yahoo' });
    data.positions[0].instrumentId = data.quotes[0].instrumentId = data.instruments[0].id;
    expect(validateImport(data).issues).toContainEqual({ path: 'instruments.0', message: expect.stringContaining('ticker') });
  });

  it('preserves historical identity and remaps snapshot references consistently', () => {
    const data = backup();
    data.snapshots = [snapshot()];
    expect(validateImport(data).issues).toEqual([]);
    let sequence = 0;
    const result = remapImport(data, 'new-owner', () => `new-${++sequence}`);
    expect(result.snapshots[0].items[0].positionId).toBe(result.positions[0].id);
    expect(result.snapshots[0].items[0].instrumentKey).toBe('equity:NYSE:EXAMPLE');
    expect(result.snapshots[0].compositionKey).toBe(compositionKey(result.snapshots[0].items));
    expect(result.snapshots[0].compositionKey).not.toBe(data.snapshots[0].compositionKey);
    expect(validateImport({ ...result, schemaVersion: 1, exportedAt: now }).issues).toEqual([]);
  });

  it('rejects forged historical totals', () => {
    const data = backup();
    data.snapshots = [{ ...snapshot(), valueUsd: '900' }];
    expect(validateImport(data).issues.some((issue) => /snapshot/.test(issue.path))).toBe(true);
  });

  it('retains a historical private instrument after a position identity changed', () => {
    const data = backup();
    const historical = snapshot();
    historical.items[0].instrumentId = 'retired-private-identity';
    data.snapshots = [historical];
    expect(validateImport(data).issues).toEqual([]);
  });

  it('rejects inconsistent historical composition even when the net sum matches', () => {
    const data = backup();
    data.snapshots = [{ ...snapshot(), compositionKey: `0x${'b'.repeat(64)}` }];
    expect(validateImport(data).data).toBeNull();
  });

  it('preserves historical FX dates without promoting them into live quotes', () => {
    const data = portfolio();
    const historical = snapshot();
    historical.items[0].fxObservedAt = now;
    historical.items[0].fxDataDate = '2026-10-09';
    data.snapshots = [historical];
    const result = validateImport(JSON.parse(exportPortfolioJson(data, 'owner', now)));
    expect(result.issues).toEqual([]);
    expect(result.data?.snapshots[0].items[0].fxDataDate).toBe('2026-10-09');
  });

  it('preserves signed DeFi net valuations', () => {
    const data = backup();
    Object.assign(data.positions[0], { assetType: 'crypto', kind: 'defi', instrumentId: null, valuationMode: 'manual_total', quantity: null, manualUnitPrice: null, manualTotalValue: '-25', protocol: 'Aave' });
    expect(validateImport(data).issues).toEqual([]);
  });

  it('rejects forged quality and cross-account observation references', () => {
    const data = backup();
    const historical = snapshot();
    historical.items[0].stale = true;
    data.snapshots = [historical];
    data.accounts.push({ ...data.accounts[0], id: 'second-account' });
    data.observations = [{ id: 'observation', ownerId: 'owner', accountId: 'second-account', positionId: null, source: 'manual', observedAt: now, fetchedAt: now, sourceAge: null, parserVersion: '1', totalValueUsd: '100', detailComplete: true }];
    data.positions[0].observationId = 'observation';
    const result = validateImport(data);
    expect(result.issues.some((issue) => issue.path.endsWith('.quality'))).toBe(true);
    expect(result.issues.some((issue) => issue.path.endsWith('.observationId'))).toBe(true);
  });

  it('remaps identities that depend on a private instrument ID', () => {
    const data = backup();
    data.instruments[0].assetType = 'other';
    data.positions[0].assetType = 'other';
    const historical = snapshot();
    Object.assign(historical.items[0], { assetType: 'other', category: 'other', instrumentKey: 'other:instrument' });
    historical.compositionKey = compositionKey(historical.items);
    data.snapshots = [historical];
    let sequence = 0;
    const restored = remapImport(data, 'new-owner', () => `new-${++sequence}`);
    expect(restored.snapshots[0].items[0].instrumentKey).toBe(`other:${restored.instruments[0].id}`);
    expect(validateImport({ ...restored, schemaVersion: 1, exportedAt: now }).issues).toEqual([]);
  });

  it('round-trips compact history summaries and removes outdated observation fingerprints on restore', () => {
    const data = portfolio();
    data.snapshots = [compactSnapshot()];
    const exported = validateImport(JSON.parse(exportPortfolioJson(data, 'owner', now)));
    expect(exported.issues).toEqual([]);
    expect(exported.data?.snapshots[0].summaries?.accounts[0].valueUsd).toBe('100');
    let sequence = 0;
    const restored = remapImport(exported.data!, 'new-owner', () => `new-${++sequence}`);
    expect(restored.snapshots[0].observationFingerprint).toBeUndefined();
    expect(restored.snapshots[0].summaries?.accounts[0].key).toBe(restored.accounts[0].id);
  });

  it('preserves rounded compact portfolio and group totals', () => {
    const data = portfolio();
    const historical = compactSnapshot();
    Object.assign(historical, { precision: 'rounded', roundingErrorUsd: '0.01' });
    Object.assign(historical.summaries!.accounts[0], { precision: 'rounded', roundingErrorUsd: '0.01' });
    Object.assign(historical.summaries!.categories[0], { precision: 'less_than', roundingErrorUsd: '0.01' });
    data.snapshots = [historical];
    const result = validateImport(JSON.parse(exportPortfolioJson(data, 'owner', now)));
    expect(result.issues).toEqual([]);
    expect(result.data?.snapshots[0].precision).toBe('rounded');
    expect(result.data?.snapshots[0].roundingErrorUsd).toBe('0.01');
    expect(result.data?.snapshots[0].summaries?.accounts[0].precision).toBe('rounded');
    expect(result.data?.snapshots[0].summaries?.categories[0].precision).toBe('less_than');
    expect(result.data?.snapshots[0].summaries?.categories[0].roundingErrorUsd).toBe('0.01');
  });

  it.each(['accounts', 'categories'] as const)('rejects incorrect compact %s totals and duplicated summary keys', (field) => {
    const data = backup();
    const historical = compactSnapshot();
    data.snapshots = [historical];
    historical.summaries![field][0].valueUsd = '999';
    expect(validateImport(data).issues.some((issue) => issue.path === `snapshots.0.summaries.${field}`)).toBe(true);
    historical.quality = 'mixed';
    expect(validateImport(data).data).toBeNull();
    historical.summaries![field] = Array.from({ length: 2 }, () => ({ ...historical.summaries![field][0], valueUsd: '50' }));
    expect(validateImport(data).issues.some((issue) => /Duplicate summary/.test(issue.message))).toBe(true);
  });

  it('accepts history totals that differ only in the last of 80 significant digits', () => {
    // Real exports sum FX-converted values per account and per item in different orders.
    const lastDigit = `100.${'0'.repeat(73)}1`;
    const data = backup();
    const compact = compactSnapshot();
    compact.summaries!.accounts[0].valueUsd = lastDigit;
    const detailed = snapshot();
    detailed.id = 'detailed';
    detailed.items[0].valueUsd = lastDigit;
    data.snapshots = [compact, detailed];
    expect(validateImport(data).issues).toEqual([]);
    compact.summaries!.accounts[0].valueUsd = '100.000001';
    expect(validateImport(data).issues).toContainEqual({ path: 'snapshots.0.summaries.accounts', message: 'Historical summaries do not agree with the snapshot total.' });
  });

  it.each(['', '0x1234', `0x${'g'.repeat(64)}`,'[["position:position","account",null,"equity","asset"]]'])('rejects malformed compact composition fingerprints %s', (key) => {
    const data = backup();
    data.snapshots = [{ ...compactSnapshot(), compositionKey: key }];
    expect(validateImport(data).issues.some((issue) => issue.path === 'snapshots.0.compositionKey')).toBe(true);
  });

  it('remaps compact composition fingerprints from detailed or current portfolio identities', () => {
    const data = backup();
    data.snapshots = [{ ...compactSnapshot(), compositionKey: evaluatePortfolio(data, now).compositionKey }];
    let sequence = 0;
    let restored = remapImport(data, 'new-owner', () => `new-${++sequence}`);
    expect(restored.snapshots[0].compositionKey).toBe(evaluatePortfolio(restored, now).compositionKey);
    const historical = snapshot();
    historical.id = 'historical-snapshot';
    historical.items[0].direction = 'liability';
    historical.compositionKey = compositionKey(historical.items);
    data.snapshots = [{ ...compactSnapshot(), compositionKey: historical.compositionKey }, historical];
    restored = remapImport(data, 'new-owner', () => `new-${++sequence}`);
    expect(restored.snapshots[0].compositionKey).toBe(restored.snapshots[1].compositionKey);
    expect(restored.snapshots[0].compositionKey).not.toBe(historical.compositionKey);
  });

  it('preserves unknown opaque historic composition and accepts summaries of deleted accounts', () => {
    const data = backup();
    const historical = compactSnapshot();
    historical.compositionKey = `0x${'b'.repeat(64)}`;
    data.snapshots = [historical];
    let sequence = 0;
    expect(remapImport(data, 'new-owner', () => `new-${++sequence}`).snapshots[0].compositionKey).toBe(historical.compositionKey);
    historical.summaries!.accounts[0].key = 'deleted-account';
    expect(validateImport(data).issues).toEqual([]);
  });

  it('preserves observation and history source precision metadata', () => {
    const data = portfolio();
    const historical = snapshot();
    Object.assign(historical.items[0], { precision: 'rounded', roundingErrorUsd: '0.005' });
    data.snapshots = [historical];
    data.observations = [{ id: 'observation', ownerId: 'owner', accountId: 'account', positionId: 'position', source: 'manual', observedAt: now, fetchedAt: now, sourceAge: null, parserVersion: '1', totalValueUsd: '100', detailComplete: true, precision: 'rounded', roundingErrorUsd: '0.005' }];
    const result = validateImport(JSON.parse(exportPortfolioJson(data, 'owner', now)));
    expect(result.issues).toEqual([]);
    expect(result.data?.snapshots[0].items[0].roundingErrorUsd).toBe('0.005');
    expect(result.data?.observations[0].precision).toBe('rounded');
  });

  it('accepts old compact history without optional summaries', () => {
    const data = backup();
    data.snapshots = [{ ...snapshot(), detailed: false, items: [] }];
    expect(validateImport(data).issues).toEqual([]);
  });
});

describe('CSV positions', () => {
  it.each([
    { value: 'cy', jurisdiction: 'CY' },
    { value: ' Decentralized ', jurisdiction: 'decentralized' },
    { value: '', jurisdiction: undefined }
  ])('reads the jurisdiction column "$value" in any letter case', ({ value, jurisdiction }) => {
    const data = portfolio();
    const csv = `${header},jurisdiction\nMain,broker,equity,instrument,EXAMPLE,NYSE,USD,2,manual_price,10,,asset,,,,${now},,"${value}"`;
    const result = parsePositionCsv(csv, data);
    expect(result.issues).toEqual([]);
    expect(result.positions[0].jurisdiction).toBe(jurisdiction);
    expect('jurisdiction' in result.positions[0]).toBe(jurisdiction !== undefined);
  });

  it('round-trips quoted multiline text and warns about potential duplicates', () => {
    const data = portfolio();
    data.positions[0].note = 'A, "quoted"\nnote';
    const result = parsePositionCsv(positionsToCsv(data), data);
    expect(result.issues).toEqual([]);
    expect(result.positions).toHaveLength(1);
    expect(result.positions[0].note).toBe(data.positions[0].note);
    expect(result.positions[0].manualUnitPrice).toBe('40');
    expect(result.duplicates).toHaveLength(1);
  });

  it('escapes spreadsheet formulas in exported text cells', () => {
    const data = portfolio();
    data.positions[0].note = '=HYPERLINK("https://example.com")';
    expect(positionsToCsv(data)).toContain("'=HYPERLINK");
  });

  it('reports malformed CSV and unknown accounts by row', () => {
    expect(parsePositionCsv('account_name\n"unterminated', portfolio()).issues.length).toBeGreaterThan(0);
    const result = parsePositionCsv(`${header}\nUnknown,broker,equity,instrument,EXAMPLE,NYSE,USD,2,manual_price,10,,asset,,,,${now},`, portfolio());
    expect(result.positions).toEqual([]);
    expect(result.issues[0].path).toMatch(/2/);
  });

  it('does not guess a timezone for offset-free dates', () => {
    const csv = `${header}\nMain,broker,equity,instrument,EXAMPLE,NYSE,USD,2,manual_price,10,,asset,,,,2026-10-09T12:00:00,`;
    expect(parsePositionCsv(csv, portfolio()).issues.some((issue) => /timezone|offset/i.test(issue.message))).toBe(true);
    const result = parsePositionCsv(csv, portfolio(), 'America/New_York');
    expect(result.issues).toEqual([]);
    expect(result.positions[0].observedAt).toBe('2026-10-09T16:00:00.000Z');
  });

  it('accepts minute precision ISO dates with an explicitly selected timezone', () => {
    const csv = `${header}\nMain,broker,equity,instrument,EXAMPLE,NYSE,USD,2,manual_price,10,,asset,,,,2026-10-09T12:34,`;
    const result = parsePositionCsv(csv, portfolio(), 'America/New_York');
    expect(result.issues).toEqual([]);
    expect(result.positions[0].observedAt).toBe('2026-10-09T16:34:00.000Z');
  });

  it('accepts manual total without quantity or unit price', () => {
    const csv = `${header}\nMain,broker,other,,,,USD,,manual_total,,250,asset,,,,${now},Private holding`;
    const result = parsePositionCsv(csv, portfolio());
    expect(result.issues).toEqual([]);
    expect(result.positions[0].quantity).toBeNull();
    expect(result.positions[0].manualTotalValue).toBe('250');
  });

  it('rejects personal prices on cash and unmatched token identity', () => {
    const csv = `${header}\nMain,broker,cash,,,,EUR,100,manual_price,2,,asset,,,,${now},\nMain,broker,crypto,unknown,TOKEN,,USD,1,market,,,asset,1,,,${now},`;
    const result = parsePositionCsv(csv, portfolio());
    expect(result.positions).toEqual([]);
    expect(result.issues.length).toBeGreaterThanOrEqual(2);
  });

  it.each(['2026-03-08T02:30:00', '2026-11-01T01:30:00'])('rejects a nonexistent or ambiguous New York wall time %s', (time) => {
    const csv = `${header}\nMain,broker,other,,,,USD,,manual_total,,250,asset,,,,${time},`;
    const result = parsePositionCsv(csv, portfolio(), 'America/New_York');
    expect(result.positions).toEqual([]);
    expect(result.issues.some((issue) => /Ambiguous or nonexistent/.test(issue.message))).toBe(true);
  });

  it('rejects unsupported CSV fields instead of accepting personal FX overrides', () => {
    const csv = `${header},fx_rate\nMain,broker,cash,,,,EUR,100,fx,,,asset,,,,${now},,2`;
    expect(parsePositionCsv(csv, portfolio()).issues.some((issue) => /fx_rate/.test(issue.message))).toBe(true);
  });

  it('omits archived account positions from current CSV export', () => {
    const data = portfolio();
    data.accounts[0].archived = true;
    expect(positionsToCsv(data).split('\r\n')).toHaveLength(1);
  });

  it('round-trips negative DeFi net amounts without treating numbers as formulas', () => {
    const data = portfolio();
    Object.assign(data.positions[0], { assetType: 'crypto', kind: 'defi', instrumentId: null, valuationMode: 'manual_total', quantity: null, manualUnitPrice: null, manualTotalValue: '-25', protocol: 'Aave' });
    const result = parsePositionCsv(positionsToCsv(data), data);
    expect(result.issues).toEqual([]);
    expect(result.positions[0].manualTotalValue).toBe('-25');
  });
});
