import { createSnapshot, DEBANK_SYNC_LIMIT, exportPortfolioJson, parsePositionCsv, positionsToCsv, previewImport, remapImport, validateImport } from '#lib/domain/index.ts';
import type { PortfolioData } from '#lib/domain/types.ts';
import { applyMutation } from '#lib/shared/operations.ts';
import { attributeHistory } from '#lib/domain/layers.ts';

/** Where the demo keeps its portfolio: this browser tab's session storage. */
const STORAGE_KEY = 'portfolio-demo';
const DEMO_OWNER = '00000000-0000-4000-8000-000000000001';
const debank = { walletLimit: DEBANK_SYNC_LIMIT };

/** The demo's portfolio, and the last refresh status a test may have left beside it. */
type Saved = { state: PortfolioData; version: number; refresh?: unknown };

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
      case 'position_history': return { snapshots: state.snapshots.filter(snapshot => snapshot.detailed), prices: {} };
      case 'search_stocks': {
        const query = String(payload.query).toLowerCase();
        return { stocks: state.instruments.filter(item => ['equity', 'fund'].includes(item.assetType) && `${item.symbol} ${item.name}`.toLowerCase().includes(query))
          .map(item => ({ symbol: item.providerId ?? item.symbol, name: item.name, exchange: item.exchange, assetType: item.assetType })) };
      }
      case 'stock_quote': return instrumentQuote(String(payload.symbol));
      case 'export_json': return { backup: exportPortfolioJson(state, DEMO_OWNER) };
      case 'export_csv': return { csv: positionsToCsv(state) };
      case 'portfolio_attribution': return attributeHistory(state.snapshots.filter(point => point.timestamp >= String(payload.from) && point.timestamp <= String(payload.to)));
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
