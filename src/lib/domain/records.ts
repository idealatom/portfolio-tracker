import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import type { Instrument, Observation, Position, Quote } from './types.ts';

/** A position with every field that has a natural default filled in: callers give what identifies and values it. */
export function newPosition(fields: Pick<Position, 'id' | 'ownerId' | 'accountId' | 'name' | 'observedAt'> & Partial<Position>): Position {
  return {
    instrumentId: null, assetType: 'cash', kind: 'standard', direction: 'asset', quantity: null, valuationMode: 'fx', currency: 'USD',
    manualUnitPrice: null, manualTotalValue: null, chainId: null, protocol: null, pool: null, priceObservedAt: null,
    observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1,
    ...fields
  };
}

/** An instrument quoted in USD per unit, without a provider, listing or chain unless given. */
export function newInstrument(fields: Pick<Instrument, 'id' | 'assetType' | 'name' | 'symbol'> & Partial<Instrument>): Instrument {
  return {
    currency: 'USD', quoteUnitFactor: '1', provider: null, providerId: null, exchange: null, isin: null,
    chainId: null, contractAddress: null, native: false, iconUrl: null, ...fields
  };
}

/** An account-level observation; a position-level one names its position. */
export function newObservation(fields: Pick<Observation, 'id' | 'ownerId' | 'accountId' | 'source' | 'observedAt' | 'fetchedAt' | 'parserVersion'> & Partial<Observation>): Observation {
  return { positionId: null, sourceAge: null, totalValueUsd: null, detailComplete: false, ...fields };
}

const newer = (left: Quote, right: Quote) => Date.parse(left.observedAt) > Date.parse(right.observedAt);

/** The latest market quote of each instrument and the latest exchange rate of each currency, found in one pass. */
export interface QuoteIndex {
  market(instrumentId: string | null): Quote | undefined;
  fx(currency: string): Quote | undefined;
}

export function quoteIndex(quotes: readonly Quote[]): QuoteIndex {
  const market = new Map<string | null, Quote>();
  const fx = new Map<string, Quote>();
  for (const quote of quotes) {
    const [rows, key] = quote.kind === 'fx' ? [fx as Map<string | null, Quote>, quote.currency] : [market, quote.instrumentId];
    const current = rows.get(key);
    // Of quotes observed at the same instant, the first one listed wins.
    if (!current || newer(quote, current)) rows.set(key, quote);
  }
  return { market: id => market.get(id), fx: currency => fx.get(currency) };
}

/** `quotes` with `incoming` added by ID; a saved quote stays only when it was observed later. */
export function mergeQuotes(quotes: readonly Quote[], incoming: readonly Quote[]): Quote[] {
  const merged = new Map(quotes.map(quote => [quote.id, quote]));
  for (const quote of incoming) {
    const saved = merged.get(quote.id);
    if (!saved || !newer(saved, quote)) merged.set(quote.id, quote);
  }
  return [...merged.values()];
}

/** keccak-256 of a value's JSON as 0x-prefixed hex: how a snapshot fingerprints what it counted. */
export function fingerprint(value: unknown): string {
  return `0x${bytesToHex(keccak_256(utf8ToBytes(JSON.stringify(value))))}`;
}

/** The EIP-55 mixed-case form of a lowercase hex address (40 characters after 0x). */
export function eip55(lowercase: string): string {
  const hex = lowercase.slice(2);
  const hash = bytesToHex(keccak_256(utf8ToBytes(hex)));
  return `0x${[...hex].map((char, index) => Number.parseInt(hash[index], 16) >= 8 ? char.toUpperCase() : char).join('')}`;
}
