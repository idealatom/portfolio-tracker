import { createSnapshot, Decimal, isDecimal, isIsoDate, DEBANK_SYNC_LIMIT, exportPortfolioJson, parsePositionCsv, positionsToCsv, previewImport, remapImport, validateImport } from '#lib/domain/index.ts';
import { isTransferNote, type HoldingHistoryPoint } from '#lib/domain/holding-history.ts';
import type { PortfolioData } from '#lib/domain/types.ts';
import type { WalletActivity, WalletActivityCursor } from '#lib/domain/wallet-activity.ts';
import { applyMutation } from '#lib/shared/operations.ts';

/** Where the demo keeps its portfolio: this browser tab's session storage. */
const STORAGE_KEY = 'portfolio-demo';
const DEMO_OWNER = '00000000-0000-4000-8000-000000000001';
const debank = { walletLimit: DEBANK_SYNC_LIMIT };

/** The demo's portfolio, and the last refresh status a test may have left beside it. */
type Saved = { state: PortfolioData; version: number; refresh?: unknown };

/** The local demo reads the same portable transfer records that a database restore accepts. */
function walletActivity(state: PortfolioData, accountId?: string, before?: WalletActivityCursor): WalletActivity {
  const wallets = new Map(state.accounts.filter(account => account.kind === 'evm' && account.address)
    .map(account => [account.address!.toLowerCase(), account.id]));
  const instruments = new Map(state.instruments.map(instrument => [instrument.id, instrument]));
  const contracts = new Set<string>();
  for (const position of state.positions) {
    const identity = position.privateInstrument ?? (position.instrumentId && instruments.get(position.instrumentId));
    if (identity && identity.assetType === 'crypto' && !identity.native && identity.chainId && identity.contractAddress) {
      contracts.add(identity.chainId + ':' + identity.contractAddress.toLowerCase());
    }
  }
  const events = new Map<string, WalletActivity['events'][number]>();
  const seen = new Set<string>();
  for (const record of state.walletTransfers ?? []) {
    const { accountId: owner, walletAddress, blockHash, at, chainId, txHash, blockNumber, ...movement } = record;
    if (wallets.get(walletAddress.toLowerCase()) !== owner || movement.rawQuantity === '0'
      || !contracts.has(chainId + ':' + movement.tokenId.toLowerCase())) continue;
    const key = chainId + ':' + txHash;
    const log = key + ':' + movement.logIndex;
    if (seen.has(log)) continue;
    seen.add(log);
    const event = events.get(key) ?? { at, chainId, txHash, blockNumber, movements: [] };
    event.movements.push({ ...movement, fromAccountId: wallets.get(movement.from.toLowerCase()), toAccountId: wallets.get(movement.to.toLowerCase()) });
    events.set(key, event);
  }
  const newest = (a: WalletActivityCursor, b: WalletActivityCursor) => Date.parse(b.at) - Date.parse(a.at)
    || b.chainId.localeCompare(a.chainId) || b.txHash.localeCompare(a.txHash);
  const matching = [...events.values()].filter(e => (!before || newest(e, before) > 0)
    && (!accountId || e.movements.some(m => m.fromAccountId === accountId || m.toAccountId === accountId))).sort(newest);
  const page = matching.slice(0, 30);
  for (const event of page) event.movements.sort((a, b) => a.logIndex - b.logIndex);
  const last = page.at(-1);
  return {events: page, nextBefore: matching.length > page.length && last ? { at: last.at, chainId: last.chainId, txHash: last.txHash } : null, scans: []};
}

function load(): Saved {
  const saved = sessionStorage.getItem(STORAGE_KEY);
  if (saved) return JSON.parse(saved);
  return { version: 0, state: { accounts: [], positions: [], instruments: [], quotes: [], observations: [], snapshots: [], settings: { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, observationStartedAt: null } } };
}

/**
 * The local demo's server. It answers the app's API actions from a portfolio kept in this browser tab, with the same
 * mutations, snapshots, imports and exports as the real server, so the app talks to both the same way. Market data,
 * agent access and sessions need the real server.
 */
export function demoServer() {
  let saved = load();
  const save = (state: PortfolioData) => {
    saved = { state, version: saved.version + 1 };
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
    return reply();
  };
  const reply = () => ({ state: structuredClone(saved.state), version: saved.version, profile: { id: DEMO_OWNER }, debank });
  const instrumentQuote = (symbol: string) => {
    const instrument = saved.state.instruments.find(item => item.providerId === symbol && ['equity', 'fund'].includes(item.assetType));
    const quote = saved.state.quotes.find(item => item.instrumentId === instrument?.id && item.kind !== 'fx');
    if (!instrument || !quote) throw new Error('This demo has no quote for that ticker.');
    return { instrument, quote };
  };

  return async (action: string, payload: Record<string, unknown>): Promise<any> => {
    const { state } = saved;
    switch (action) {
      case 'read': return saved.refresh ? { ...reply(), refresh: saved.refresh } : reply();
      case 'sync_wallet_activity': throw new Error('Checking the blockchain requires the running server.');
      case 'wallet_activity': return walletActivity(state, payload.accountId as string | undefined, payload.before as WalletActivityCursor | undefined);
      case 'position_history': return { snapshots: state.snapshots.filter(snapshot => snapshot.detailed), prices: {} };
      case 'preview_holding_history':
      case 'backfill_holding_history': throw new Error('Wallet lookups require the running server.');
      case 'annotate_holding_transfer':
      case 'holding_history':
      case 'save_holding_history': {
        const position = state.positions.find(row => row.id === payload.positionId);
        if (!position) throw new Error('Position not found.');
        const valueAtEntry = (quantity: string, price: string | null) => {
          const unitPriceUsd = price ?? (position.valuationMode === 'fx' && position.currency === 'USD' ? '1' : null);
          const fees = Number(position.feePercent ?? 0) || Number(position.profitFeePercent ?? 0);
          const amount = new Decimal(quantity);
          const valueUsd = amount.isZero() ? '0' : unitPriceUsd === null || fees ? null
            : amount.times(unitPriceUsd).times(position.direction === 'liability' ? -1 : 1).toFixed();
          return { unitPriceUsd, valueUsd };
        };
        let balances = state.holdingHistory ?? [];
        if (action === 'annotate_holding_transfer') {
          const row = balances.find(row => row.positionId === position.id && Date.parse(row.at) === Date.parse(String(payload.at)) && row.source === 'blockscout');
          const transfer = row?.transfers?.find(record => record.transactionHash === payload.hash && record.logIndex === payload.logIndex);
          if (!transfer || JSON.stringify(transfer.ownerNote ?? null) !== JSON.stringify(payload.previous)) throw new Error('This transfer changed. Reload and try again.');
          if (payload.note === null) delete transfer.ownerNote;
          else if (isTransferNote(payload.note)) transfer.ownerNote = payload.note;
          else throw new Error('Invalid transfer note.');
          save({ ...state, holdingHistory: balances });
        }
        if (action === 'save_holding_history') {
          const { at, quantity, unitPriceUsd } = payload;
          if (!isIsoDate(at) || Date.parse(at) > Date.now() || !isDecimal(quantity) || (unitPriceUsd !== undefined && !isDecimal(unitPriceUsd))) {
            throw new Error('Enter a past date and valid amounts.');
          }
          const instant = new Date(at).toISOString();
          balances = balances.filter(row => row.positionId !== position.id || row.source !== 'manual' || Date.parse(row.at) !== Date.parse(instant));
          balances.push({ positionId: position.id, source: 'manual', at: instant, quantity, ...valueAtEntry(quantity, unitPriceUsd ?? null) });
          save({ ...state, holdingHistory: balances });
        }
        const points = new Map<number, HoldingHistoryPoint>();
        for (const row of balances.filter(row => row.positionId === position.id)) {
          const time = Date.parse(row.at);
          const previous = points.get(time);
          if (previous?.source === 'manual') {
            if (row.transfers) previous.transfers = row.transfers;
            continue;
          }
          // Only legacy records lack a captured valuation. A saved null records an unavailable value.
          const { unitPriceUsd, valueUsd } = row.valueUsd === undefined ? valueAtEntry(row.quantity, row.unitPriceUsd) : { unitPriceUsd: row.unitPriceUsd, valueUsd: row.valueUsd };
          points.set(time, { at: row.at, quantity: row.quantity, source: row.source, valueUsd, unitPriceUsd, ...(row.transfers || previous?.transfers ? { transfers: row.transfers ?? previous?.transfers } : {}) });
        }
        return { points: [...points.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)) };
      }
      case 'search_stocks': {
        const query = String(payload.query).toLowerCase();
        return { stocks: state.instruments.filter(item => ['equity', 'fund'].includes(item.assetType) && `${item.symbol} ${item.name}`.toLowerCase().includes(query))
          .map(item => ({ symbol: item.providerId ?? item.symbol, name: item.name, exchange: item.exchange, assetType: item.assetType })) };
      }
      case 'stock_quote': return instrumentQuote(String(payload.symbol));
      case 'export_json': return { backup: exportPortfolioJson(state, DEMO_OWNER) };
      case 'export_csv': return { csv: positionsToCsv(state) };
      case 'preview_csv': return { preview: parsePositionCsv(String(payload.csv), state, payload.timezone as string | undefined) };
      case 'preview_import': return { preview: { ...previewImport(payload.backup), canRestore: !state.accounts.length && !state.positions.length && !state.snapshots.length } };
      case 'import_json': {
        if (state.accounts.length || state.positions.length || state.snapshots.length) throw new Error('Restore is available only for an empty portfolio.');
        const result = validateImport(payload.backup);
        if (!result.data || result.issues.length) throw new Error('The backup is not valid.');
        return save(remapImport(result.data, DEMO_OWNER, () => crypto.randomUUID()));
      }
      default: {
        const now = new Date().toISOString();
        const next = applyMutation(state, action, payload, DEMO_OWNER, now, debank);
        next.state.snapshots.push(createSnapshot(next.state, { id: crypto.randomUUID(), ownerId: DEMO_OWNER, reason: next.reason, timestamp: now, idempotencyKey: String(payload.idempotencyKey), previous: next.state.snapshots.at(-1) }));
        return save(next.state);
      }
    }
  };
}
