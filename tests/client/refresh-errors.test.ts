import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { refreshProblemMessage, refreshStatusMessage } from '../../src/lib/shared/refresh-errors.ts';

describe('refresh problem explanations', () => {
  it('explains every problem code the refresh and its sources can report', () => {
    const sources = ['refresh.ts', 'debank.ts', 'stocks.ts', 'prices.ts', 'bitcoin.ts', 'binance.ts'].map(file => readFileSync(`src/lib/server/${file}`, 'utf8')).join('\n');
    // fetchJson names its failures after the source it reads.
    const fetched = [...sources.matchAll(/source: '([a-z]+)', maxBytes/g)].map(match => match[1]);
    expect(fetched).toEqual(expect.arrayContaining(['fx', 'crypto', 'stock', 'bitcoin', 'binance']));
    const codes = new Set([
      ...fetched.flatMap(source => ['unavailable', 'rate_limited', 'invalid_response'].map(kind => `${source}_${kind}`)),
      ...[...sources.matchAll(/code: '([a-z_]+)'/g)].map(match => match[1]),
      ...[...sources.matchAll(/error_code: '([a-z_]+)'/g)].map(match => match[1]),
      ...[...sources.matchAll(/SourceError\('([a-z_]+)'/g)].map(match => match[1]),
      ...[...sources.matchAll(/: '([a-z_]+_unavailable)'/g)].map(match => match[1]),
      'frequency', 'daily_budget', 'executor_busy', 'quota_deferred', 'provider_timeout'
    ]);
    expect(codes.size).toBeGreaterThan(20);
    for (const code of codes) {
      const source = code.startsWith('stock') ? 'equity' : code.startsWith('fx') ? 'fx' : code.startsWith('crypto') ? 'crypto' : 'debank';
      const message = refreshProblemMessage({ source, code, symbol: 'AAPL' });
      expect(message, code).not.toContain(code.replaceAll('_', ' '));
      expect(message, code).toMatch(/^[A-Z].*\.$/);
    }
  });

  it('identifies the affected wallet token and the price still in use', () => {
    const token = { source: 'crypto', symbol: 'ETH' };
    expect(refreshProblemMessage({ ...token, code: 'price_mismatch' })).toMatch(/ETH.*20%.*keeps its DeBank value/);
    expect(refreshProblemMessage({ ...token, code: 'market_price_mismatch' })).toMatch(/ETH.*20%.*market price is still used/);
  });

  it('names the stock, falls back to a readable sentence and explains why a refresh did not start', () => {
    expect(refreshProblemMessage({ source: 'equity', code: 'stock_rate_limited', symbol: 'AAPL' })).toMatch(/^The price of AAPL could not be updated/);
    expect(refreshProblemMessage({ source: 'debank', code: 'new_problem' })).toBe('The DeBank sync did not complete (new problem). Previous values were kept; try again later.');
    expect(refreshProblemMessage({ source: 'coordinator', code: 'LEASE_LOST' })).toMatch(/stopped before it finished/);
    expect(refreshStatusMessage('deferred')).toMatch(/less than a minute ago/);
    expect(refreshStatusMessage('complete')).toBeUndefined();
  });
});
