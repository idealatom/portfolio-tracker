import { createSnapshot, DEBANK_SYNC_LIMIT, exportPortfolioJson, parsePositionCsv, positionsToCsv, previewImport, remapImport, validateImport } from '#lib/domain/index.ts';
import type { PortfolioData } from '#lib/domain/types.ts';
import { applyMutation } from '#lib/shared/operations.ts';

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
  // Demo only: the browser never submits a real wallet to an explorer.
  let preview:import('../domain/backfill.ts').BalanceSeries[]=[];
  let reports:import('../domain/backfill.ts').ScanReport[]=[];
  let previous:typeof preview=[];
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
    if (action.startsWith('wallet_backfill_')) {
      if (action==='wallet_backfill_read') return {series:state.walletHistory ?? []};
      if (action==='wallet_backfill_start') {
        const run=crypto.randomUUID();
        const until=Math.floor(Date.parse(state.settings.observationStartedAt ?? new Date().toISOString())/1000);
        const start=Math.max(payload.from?Date.parse(String(payload.from))/1000:0,until-120*86400);
        preview=state.accounts.filter(a=>!a.archived && ['bitcoin','debank'].includes(a.source) && (!payload.accountId||payload.accountId===a.id)).map(a=>{
          const btc=a.kind==='bitcoin';
          const events:import('../domain/backfill.ts').Sample[]=[];
          const prices:typeof events=[];
          for(let t=start,i=0;t<until;t+=86400,i++) {
            if (i===0 || i===40 || i===87) events.push([t,String((btc?1:15)*(i===0?1:i===40?1.7:1.4))]);
            prices.push([t,String(Math.round((btc?60000:3600)*(1+0.10*Math.sin(i/7)+i/500)))]);
          }
          return {accountId:a.id,chain:btc?'btc':'1',token:'native',symbol:btc?'BTC':'ETH',until,events,prices,source:btc?'Esplora':'Blockscout'};
        });
        reports=preview.map(s=>({accountId:s.accountId,chain:s.chain,run,status:'ready',first:s.events[0]?.[0]??null,assets:1,
          events:s.events.length,unpriced:0,active:false,gaps:['Demo data']}));
      }
      if (action==='wallet_backfill_apply') {
        previous=state.walletHistory ?? [];
        state.walletHistory=preview;
        reports=reports.map(row=>({...row,status:'applied',active:true}));
      }
      if (action==='wallet_backfill_undo') {state.walletHistory=previous; reports=[];}
      if (action==='wallet_backfill_cancel') reports=[];
      return {reports};
    }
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
