// A realistic sample portfolio: what a signed-out visitor explores, and what the seed script writes for visual review.
import { createSnapshot } from './history.ts';
import type { Account, Instrument, PortfolioData, Position, Quote, Snapshot } from './types.ts';

export const demoOwner = '00000000-0000-4000-8000-000000000001';
const DAY = 86_400_000;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/**
 * About three months of a mixed portfolio ending at `now`, with a snapshot every `stepHours`. Prices follow the same
 * seeded random walk on every call, so the sample looks the same for everyone; only its dates move with `now`.
 */
export function createDemoPortfolio({ now = Date.now(), stepHours = 3, timezone = 'Asia/Dubai' }: { now?: number; stepHours?: number; timezone?: string } = {}): PortfolioData {
  let seed = 7;
  const random = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  const start = now - 95 * DAY;
  const iso = (t: number) => new Date(t).toISOString();

  const account = (n: number, name: string, kind: Account['kind'], websiteUrl: string): Account => ({ id: id(n), ownerId: demoOwner, name, websiteUrl, kind, address: null, valuationMode: 'detailed', source: 'manual', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: false, stale: false, archived: false, version: 1 });
  const accounts = [account(1, 'Wio Bank', 'bank', 'https://wio.io'), account(2, 'Interactive Brokers', 'broker', 'https://interactivebrokers.com'), account(3, 'Binance', 'exchange', 'https://binance.com'), account(4, 'Ledger', 'other', 'https://ledger.com'), account(5, 'AngelList', 'other', 'https://angellist.com')];

  const instrument = (n: number, symbol: string, name: string, assetType: Instrument['assetType'], exchange: string): Instrument => ({ id: id(100 + n), assetType, name, symbol, currency: 'USD', quoteUnitFactor: '1', provider: 'yahoo', providerId: symbol, exchange, isin: null, chainId: null, contractAddress: null, native: false, iconUrl: null });
  const instruments = [instrument(1, 'AAPL', 'Apple Inc.', 'equity', 'NMS'), instrument(2, 'NVDA', 'NVIDIA Corporation', 'equity', 'NMS'), instrument(3, 'VOO', 'Vanguard S&P 500 ETF', 'fund', 'PCX'), instrument(4, 'MSFT', 'Microsoft Corporation', 'equity', 'NMS')];

  const coin = (n: number, symbol: string, name: string, providerId: string): Instrument => ({ id: id(150 + n), assetType: 'crypto', name, symbol, currency: 'USD', quoteUnitFactor: '1', provider: 'coingecko', providerId, exchange: null, isin: null, chainId: null, contractAddress: null, native: false, iconUrl: null });
  const base = (n: number, accountId: string, name: string, extra: Partial<Position>): Position => ({ id: id(200 + n), ownerId: demoOwner, accountId, instrumentId: null, name, assetType: 'cash', kind: 'standard', direction: 'asset', quantity: '0', valuationMode: 'fx', currency: 'USD', manualUnitPrice: null, manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: iso(start), priceObservedAt: null, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, locked: false, withdrawalRestriction: '', closed: false, version: 1, ...extra });
  const positions: Position[] = [
    base(1, id(1), 'Current account', { quantity: '42350.18', currency: 'AED' }),
    base(2, id(1), 'USD savings', { quantity: '18420.55' }),
    base(3, id(1), 'Fixed deposit 6M', { kind: 'bank_deposit', quantity: '100000', currency: 'AED', unlockAt: iso(now + 41 * DAY), locked: true }),
    base(4, id(2), 'Apple Inc.', { assetType: 'equity', instrumentId: id(101), quantity: '120', valuationMode: 'market', entryPrice: '182.40' }),
    base(5, id(2), 'NVIDIA Corporation', { assetType: 'equity', instrumentId: id(102), quantity: '310', valuationMode: 'market', entryPrice: '96.10', feePercent: '0.2' }),
    base(6, id(2), 'Vanguard S&P 500 ETF', { assetType: 'fund', instrumentId: id(103), quantity: '95', valuationMode: 'market', entryPrice: '470' }),
    base(7, id(2), 'Microsoft Corporation', { assetType: 'equity', instrumentId: id(104), quantity: '40', valuationMode: 'market', entryPrice: '402.5' }),
    base(8, id(3), 'Bitcoin', { privateInstrument: coin(1, 'BTC', 'Bitcoin', 'bitcoin'), assetType: 'crypto', quantity: '0.85', valuationMode: 'manual_price', manualUnitPrice: '0' }),
    base(9, id(3), 'Ethereum', { privateInstrument: coin(2, 'ETH', 'Ethereum', 'ethereum'), assetType: 'crypto', quantity: '14.2', valuationMode: 'manual_price', manualUnitPrice: '0' }),
    base(10, id(4), 'Solana', { privateInstrument: coin(3, 'SOL', 'Solana', 'solana'), assetType: 'crypto', quantity: '220', valuationMode: 'manual_price', manualUnitPrice: '0', unlockAt: iso(now + 12 * DAY), locked: true }),
    base(11, id(5), 'Acme Robotics — Series B', { assetType: 'private', quantity: null, valuationMode: 'manual_total', manualTotalValue: '60000', locked: true, unlockAt: null, withdrawalRestriction: 'Transferable only after IPO or acquisition' }),
    base(12, id(5), 'Northwind AI pre-IPO', { assetType: 'private', quantity: '1500', valuationMode: 'manual_total', manualTotalValue: '45000', entryPrice: '20', profitFeePercent: '20', feePercent: '2', unlockAt: iso(now + 160 * DAY), locked: true }),
    base(13, id(1), 'Credit card', { direction: 'liability', quantity: '3240.90' })
  ];

  const prices: Record<string, number> = { [id(101)]: 214, [id(102)]: 128, [id(103)]: 512, [id(104)]: 418, btc: 61000, eth: 2450, sol: 142 };
  const drift: Record<string, number> = { [id(101)]: 0.0004, [id(102)]: 0.0012, [id(103)]: 0.0003, [id(104)]: 0.0003, btc: 0.0009, eth: 0.0006, sol: 0.0008 };
  const volatility: Record<string, number> = { [id(101)]: 0.008, [id(102)]: 0.018, [id(103)]: 0.005, [id(104)]: 0.007, btc: 0.016, eth: 0.02, sol: 0.026 };
  // The walk was tuned for a step every three hours; longer steps move prices as far as the steps they stand for.
  const scale = stepHours / 3;

  const data: PortfolioData = { accounts, positions, instruments, quotes: [], observations: [], snapshots: [], settings: { timezone, timeFormat: '24h', observationStartedAt: iso(start) } };
  const snapshots: Snapshot[] = [];
  const touch = (n: number, patch: Partial<Position>) => { Object.assign(data.positions.find(item => item.id === id(200 + n))!, patch); };
  let n = 0;
  for (let t = start; t <= now; t += stepHours * 3_600_000) {
    const step = (t - start) / (now - start);
    for (const key of Object.keys(drift)) prices[key] *= 1 + drift[key] * scale + (random() - 0.5) * 2 * volatility[key] * 0.6 * Math.sqrt(scale);
    data.quotes = [
      ...instruments.map((item): Quote => ({ id: `q-${item.id}`, instrumentId: item.id, currency: 'USD', price: prices[item.id].toFixed(2), kind: 'delayed', source: 'yahoo', observedAt: iso(t), fetchedAt: iso(t), dataDate: null, stale: false })),
      { id: 'fx-aed', instrumentId: null, currency: 'AED', price: '0.2723', kind: 'fx', source: 'fx', observedAt: iso(t), fetchedAt: iso(t), dataDate: null, stale: false }
    ];
    const at = iso(t);
    touch(8, { manualUnitPrice: prices.btc.toFixed(2), priceObservedAt: at, observedAt: at });
    touch(9, { manualUnitPrice: prices.eth.toFixed(2), priceObservedAt: at, observedAt: at });
    touch(10, { manualUnitPrice: prices.sol.toFixed(2), priceObservedAt: at, observedAt: at });
    for (const k of [1, 2, 3, 13]) touch(k, { observedAt: at });
    // Private investments are re-confirmed rarely, so most snapshots include a value older than 7 days.
    if (step < 0.02) touch(11, { observedAt: at, priceObservedAt: at });
    if (step > 0.55 && step < 0.56) touch(11, { manualTotalValue: '72000', observedAt: at, priceObservedAt: at });
    if (step < 0.02) touch(12, { observedAt: at, priceObservedAt: at });
    if (step > 0.7 && step < 0.71) touch(12, { manualTotalValue: '52000', observedAt: at, priceObservedAt: at });
    // A deposit appears a third of the way through.
    if (step > 0.33 && !data.positions.some(item => item.id === id(214))) data.positions.push(base(14, id(1), 'Emergency fund', { quantity: '25000', observedAt: at }));
    // Like the app, the last month keeps one detailed snapshot a day, which the change column prices holdings from, and
    // the last two days keep every one.
    const age = now - t;
    const detailed = age <= 2 * DAY || (age <= 32 * DAY && new Date(t).getUTCHours() < stepHours);
    snapshots.push(createSnapshot(data, { id: `s-${n++}`, ownerId: demoOwner, timestamp: at, reason: 'refresh', idempotencyKey: `i-${n}`, previous: snapshots.at(-1), detailed }));
  }
  data.snapshots = snapshots;
  return data;
}
