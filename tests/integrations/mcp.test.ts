import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { StoredPortfolio } from '../../src/lib/server/types.ts';
import type { Account, Instrument, Position, Quote } from '../../src/lib/domain/types.ts';
import { PASSWORD, SESSION, stubHandler } from './support.ts';

const owner = '11111111-1111-4111-8111-111111111111';
const bankId = '22222222-2222-4222-8222-222222222222';
const cashId = '33333333-3333-4333-8333-333333333333';
const writeToken = `ptk_${'a'.repeat(64)}`;
const readToken = `ptk_${'b'.repeat(64)}`;
const base = 'https://portfolio.example/mcp';
const config = { password: PASSWORD };
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const chart = () => ({ chart: { result: [{ meta: { symbol: 'AAPL', longName: 'Apple Inc.', exchangeName: 'NMS', instrumentType: 'EQUITY', currency: 'USD', regularMarketPrice: 150, regularMarketTime: Math.floor(Date.now() / 1000) - 3600 } }], error: null } });

const bank = (): Account => ({ id: bankId, ownerId: owner, name: 'Savings bank', kind: 'bank', address: null, valuationMode: 'detailed', source: 'manual', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: true, stale: false, archived: false, version: 1 });
const cash = (): Position => ({ id: cashId, ownerId: owner, accountId: bankId, instrumentId: null, name: 'EUR cash', assetType: 'cash', kind: 'standard', direction: 'asset', quantity: '1000', valuationMode: 'fx', currency: 'EUR', manualUnitPrice: null, manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: '2026-11-01T10:00:00.000Z', priceObservedAt: null, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 1, locked: false });
const eurRate = (): Quote => ({ id: 'fx:EUR', instrumentId: null, currency: 'EUR', price: '1.1', kind: 'fx', source: 'ecb', observedAt: new Date().toISOString(), fetchedAt: new Date().toISOString(), dataDate: null, stale: false });

/** The real API handler over an in-memory database that applies commits the way the RPCs do. */
function harness() {
  let stored: StoredPortfolio = { accounts: [bank()], positions: [cash()], instruments: [], quotes: [eurRate()], observations: [], snapshots: [], settings: { timezone: 'UTC', observationStartedAt: null }, version: 3 };
  const tokens = new Map([[hash(writeToken), 'write'], [hash(readToken), 'read']]);
  const calls: string[] = [];
  const handler = stubHandler(config, async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === 'query1.finance.yahoo.com') return Response.json(url.pathname.includes('search') ? { quotes: [{ symbol: 'AAPL', longname: 'Apple Inc.', quoteType: 'EQUITY', exchDisp: 'NASDAQ' }] } : chart());
    const name = url.pathname.split('/').at(-1)!;
    const body = JSON.parse(String(init?.body ?? '{}'));
    calls.push(name);
    if (name === 'resolve_agent_token') {
      const access = tokens.get(body.p_token_hash);
      return Response.json(access ? { id: '44444444-4444-4444-8444-444444444444', ownerId: owner, access } : null);
    }
    if (name === 'get_portfolio') {
      const snapshots = body.p_mode === 'current' ? [] : stored.snapshots;
      return Response.json(structuredClone({ ...stored, snapshots }));
    }
    if (name === 'resolve_session') return Response.json({ ownerId: owner });
    if (name === 'get_refresh_status' || name === 'get_operation_result') return Response.json(null);
    if (name === 'get_instrument_quotes') return Response.json(stored.quotes.filter(quote => body.p_instrument_ids.includes(quote.instrumentId)));
    if (name === 'store_quotes') {
      stored.instruments = [...stored.instruments.filter(item => !body.p_instruments.some((next: Instrument) => next.id === item.id)), ...body.p_instruments];
      stored.quotes = [...stored.quotes.filter(item => !body.p_quotes.some((next: Quote) => next.id === item.id)), ...body.p_quotes];
      return new Response(null, { status: 204 });
    }
    if (name === 'commit_portfolio' || name === 'delete_account') {
      if (body.p_expected_version !== stored.version) return Response.json({ message: 'VERSION_CONFLICT' }, { status: 409 });
      stored = { ...stored, ...body.p_state, snapshots: [...stored.snapshots, body.p_snapshot], version: stored.version + 1 };
      return Response.json({ version: stored.version });
    }
    return Response.json({ message: `unexpected ${name}` }, { status: 500 });
  });
  let id = 0;
  const post = (body: unknown, headers: Record<string, string> = {}, url = base) => handler(new Request(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify(body) }));
  /** A modern (2026-07-28) request with its metadata in `_meta` and mirrored into headers. */
  const modern = (method: string, params: Record<string, unknown> = {}, token = writeToken, headers: Record<string, string> = {}) => post(
    { jsonrpc: '2.0', id: ++id, method, params: { ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' } } } },
    { authorization: `Bearer ${token}`, 'mcp-protocol-version': '2026-07-28', 'mcp-method': method, ...(typeof params.name === 'string' ? { 'mcp-name': params.name } : {}), ...headers });
  const tool = async (name: string, args: Record<string, unknown> = {}, token = writeToken) => {
    const response = await modern('tools/call', { name, arguments: args }, token);
    expect(response.status).toBe(200);
    const { result } = await response.json();
    return { result, data: result.structuredContent as any, text: result.content[0].text as string };
  };
  return { post, modern, tool, calls, stored: () => stored };
}

describe('MCP transport', () => {
  it('answers a legacy initialize handshake and lists tools without a session', async () => {
    const h = harness();
    const response = await h.post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'legacy', version: '1' } } }, { authorization: `Bearer ${writeToken}` });
    expect(response.status).toBe(200);
    expect(response.headers.get('mcp-session-id')).toBeNull();
    const { result } = await response.json();
    expect(result).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'portfolio-tracker' } });
    expect(result.instructions).toContain('get_portfolio');
    expect((await h.post({ jsonrpc: '2.0', method: 'notifications/initialized' }, { authorization: `Bearer ${writeToken}`, 'mcp-protocol-version': '2025-06-18' })).status).toBe(202);
    const list = await (await h.post({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { authorization: `Bearer ${writeToken}`, 'mcp-protocol-version': '2025-06-18' })).json();
    expect(list.result.tools.map((tool: { name: string }) => tool.name)).toContain('save_position');
    expect(list.result.resultType).toBeUndefined();
  });

  it('offers the newest legacy version when a client asks for an unknown one', async () => {
    const h = harness();
    const { result } = await (await h.post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-01-01' } }, { authorization: `Bearer ${writeToken}` })).json();
    expect(result.protocolVersion).toBe('2025-11-25');
  });

  it('serves modern stateless discovery and lists cacheable tools', async () => {
    const h = harness();
    const discover = await (await h.modern('server/discover')).json();
    expect(discover.result).toMatchObject({ resultType: 'complete', supportedVersions: expect.arrayContaining(['2026-07-28', '2025-11-25']), capabilities: { tools: {} }, _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'portfolio-tracker' } } });
    const list = await (await h.modern('tools/list')).json();
    expect(list.result).toMatchObject({ resultType: 'complete', cacheScope: 'private', ttlMs: expect.any(Number) });
    expect(list.result.tools.find((tool: { name: string }) => tool.name === 'get_portfolio').annotations.readOnlyHint).toBe(true);
  });

  it('rejects mismatched headers and unsupported versions with modern errors', async () => {
    const h = harness();
    const mismatch = await h.modern('tools/list', {}, writeToken, { 'mcp-method': 'tools/call' });
    expect(mismatch.status).toBe(400);
    expect((await mismatch.json()).error.code).toBe(-32020);
    const name = await h.modern('tools/call', { name: 'get_portfolio', arguments: {} }, writeToken, { 'mcp-name': 'close_position' });
    expect((await name.json()).error.code).toBe(-32020);
    const encoded = await h.modern('tools/call', { name: 'get_portfolio', arguments: {} }, writeToken, { 'mcp-name': `=?base64?${btoa('get_portfolio')}?=` });
    expect(encoded.status).toBe(200);
    const unsupported = await h.post({ jsonrpc: '2.0', id: 9, method: 'tools/list', params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2099-01-01' } } }, { authorization: `Bearer ${writeToken}`, 'mcp-protocol-version': '2099-01-01', 'mcp-method': 'tools/list' });
    expect(unsupported.status).toBe(400);
    expect((await unsupported.json()).error).toMatchObject({ code: -32022, data: { requested: '2099-01-01', supported: expect.arrayContaining(['2026-07-28']) } });
    const unknown = await h.modern('prompts/list');
    expect(unknown.status).toBe(404);
    expect((await unknown.json()).error.code).toBe(-32601);
  });

  it('requires a valid token before reading anything, and accepts it in the URL', async () => {
    const h = harness();
    for (const headers of [{} as Record<string, string>, { authorization: 'Bearer not-a-token' }, { authorization: `Bearer ptk_${'c'.repeat(64)}` }]) {
      const response = await h.post({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, headers);
      expect(response.status).toBe(401);
      expect(response.headers.get('www-authenticate')).toMatch(/^Bearer/);
    }
    expect(h.calls.filter(name => name !== 'resolve_agent_token')).toEqual([]);
    const response = await h.post({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, {}, `${base}/${readToken}`);
    expect(response.status).toBe(200);
  });

  it('allows other origins, answers preflight, and refuses GET and DELETE', async () => {
    const h = harness();
    const response = await h.post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { authorization: `Bearer ${writeToken}`, origin: 'https://agent.example' });
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    const handler = stubHandler(config, async () => Response.json(null));
    expect((await handler(new Request(base, { method: 'OPTIONS' }))).status).toBe(204);
    expect((await handler(new Request(base, { method: 'GET' }))).status).toBe(405);
    expect((await handler(new Request(base, { method: 'DELETE' }))).status).toBe(405);
  });

  it('keeps the app endpoint closed to agent tokens', async () => {
    const h = harness();
    const response = await h.post({ action: 'list_agent_tokens' }, { authorization: `Bearer ${writeToken}` }, 'https://portfolio.example/api');
    expect(response.status).toBe(401);
  });
});

describe('portfolio tools', () => {
  it('reads the portfolio with ids and USD values', async () => {
    const h = harness();
    const { data } = await h.tool('get_portfolio');
    expect(data.total).toMatchObject({ valueUsd: '1100.00', quality: 'complete' });
    expect(data.accounts).toEqual([expect.objectContaining({ id: bankId, name: 'Savings bank', valueUsd: '1100.00', openPositions: 1 })]);
    expect(data.positions).toEqual([expect.objectContaining({ id: cashId, type: 'cash', quantity: '1000', currency: 'EUR', valueUsd: '1100.00', version: 1 })]);
    expect(data.allocation).toEqual([{ assetClass: 'cash', valueUsd: '1100.00', sharePercent: '100' }]);
  });

  it('changes one field of a position and records it as checked now', async () => {
    const h = harness();
    const { data } = await h.tool('save_position', { id: cashId, quantity: 1500 });
    expect(data.position).toMatchObject({ id: cashId, quantity: '1500', currency: 'EUR', name: 'EUR cash', valueUsd: '1650.00', version: 2 });
    expect(Date.parse(data.position.checkedAt)).toBeGreaterThan(Date.parse('2026-11-02'));
    expect(data.portfolioValueUsd).toBe('1650.00');
    expect(h.stored().version).toBe(4);
    expect(h.stored().snapshots).toHaveLength(1);
  });

  it('reports amounts to eight decimals and investment results in cents', async () => {
    const h = harness();
    const { data } = await h.tool('save_position', {
      accountId: bankId, type: 'other', name: 'Fund', currency: 'EUR', quantity: '894.0939597315432', unitPrice: '24.493712345', entryPrice: '2.729524810449666'
    });
    expect(data.position).toMatchObject({ quantity: '894.09395973', unitPrice: '24.49371235', entryPrice: '2.72952481' });
    expect(data.position.investment).toMatchObject({ invested: '2440.45', netValue: expect.stringMatching(/^\d+\.\d{2}$/), profit: expect.stringMatching(/^\d+\.\d{2}$/) });
    expect(h.stored().positions.at(-1)).toMatchObject({ quantity: '894.0939597315432', entryPrice: '2.729524810449666' });
  });

  it('adds a listed stock by ticker with its market price', async () => {
    const h = harness();
    const { data } = await h.tool('save_position', { accountId: bankId, type: 'stock', symbol: 'AAPL', quantity: '10' });
    expect(data.position).toMatchObject({ type: 'stock', name: 'Apple Inc.', valuation: 'market', currency: 'USD', valueUsd: '1500.00', instrument: { instrumentId: 'yahoo:AAPL', marketPrice: true } });
    expect(h.calls).toContain('store_quotes');
  });

  it('adds crypto by CoinGecko id at a manual price', async () => {
    const h = harness();
    const { data } = await h.tool('save_position', { accountId: bankId, type: 'crypto', coin: 'bitcoin', quantity: '0.5', unitPrice: '90000' });
    expect(data.position).toMatchObject({ name: 'Bitcoin', valuation: 'manual_price', unitPrice: '90000', valueUsd: '45000.00', instrument: { coin: 'bitcoin', symbol: 'BTC' } });
  });

  it('sets and clears the price reminder of a hand-priced position without counting it as a check', async () => {
    const h = harness();
    const { data: added } = await h.tool('save_position', { accountId: bankId, type: 'other', name: 'Car', valuation: 'manual_total', totalValue: '4000', priceReminder: 'never' });
    expect(added.position).toMatchObject({ name: 'Car', priceReminder: 'never' });
    const { data: cleared } = await h.tool('save_position', { id: added.position.id, priceReminder: null });
    expect(cleared.position.priceReminder).toBeUndefined();
    expect(cleared.position.checkedAt).toBe(added.position.checkedAt);
    const invalid = await h.tool('save_position', { id: added.position.id, priceReminder: 'daily' });
    expect(invalid.result.isError).toBe(true);
  });

  it('returns validation problems as tool errors the agent can fix', async () => {
    const h = harness();
    const missing = await h.tool('save_position', { accountId: bankId, type: 'other', name: 'Watch', valuation: 'manual_price', quantity: '1' });
    expect(missing.result.isError).toBe(true);
    expect(missing.text).toMatch(/unitPrice/);
    const unknown = await h.tool('save_position', { id: '99999999-9999-4999-8999-999999999999', quantity: '1' });
    expect(unknown.result.isError).toBe(true);
    expect(unknown.text).toMatch(/not found/i);
    expect(h.stored().version).toBe(3);
  });

  it('refuses misspelled and missing arguments instead of ignoring them', async () => {
    const h = harness();
    const typo = await h.tool('save_position', { id: cashId, qty: '5' });
    expect(typo.result.isError).toBe(true);
    expect(typo.text).toMatch(/save_position does not take "qty"\. Its arguments are: id, accountId, type, .*quantity/);
    const missing = await h.tool('close_position', {});
    expect(missing.result.isError).toBe(true);
    expect(missing.text).toBe('close_position needs "id".');
    expect(h.stored().version).toBe(3);
  });

  it('closes a position and archives an account', async () => {
    const h = harness();
    expect((await h.tool('close_position', { id: cashId })).data).toMatchObject({ closed: true, portfolioValueUsd: '0.00' });
    expect(h.stored().positions[0].closed).toBe(true);
    expect((await h.tool('archive_account', { id: bankId })).data).toMatchObject({ archived: true });
    expect(h.stored().accounts[0].archived).toBe(true);
    expect((await h.tool('archive_account', { id: bankId, restore: true })).data).toMatchObject({ archived: false });
  });

  it('rejects an unversioned deletion and one approved before the account changed', async () => {
    const h = harness();
    const { data } = await h.tool('get_portfolio', {});
    expect((await h.tool('delete_account', { id: bankId })).text).toMatch(/expectedVersion/);
    h.stored().positions.push({ ...cash(), id: crypto.randomUUID() });
    h.stored().version++;
    const stale = await h.tool('delete_account', { id: bankId, expectedVersion: data.version });
    expect(stale.result.isError).toBe(true);
    expect(stale.text).toMatch(/confirm.*again/i);
    expect(h.calls).not.toContain('delete_account');
    expect(h.stored().positions).toHaveLength(2);
  });

  it('deletes an account with its positions for good', async () => {
    const h = harness();
    const review = await h.tool('get_portfolio', {});
    const { data } = await h.tool('delete_account', { id: bankId, expectedVersion: review.data.version });
    expect(data).toMatchObject({ accountId: bankId, name: 'Savings bank', deleted: true, positionsDeleted: 1, portfolioValueUsd: '0.00' });
    expect(h.stored()).toMatchObject({ accounts: [], positions: [], version: 4 });
    expect(h.calls).toContain('delete_account');
    const again = await h.tool('delete_account', { id: bankId, expectedVersion: 4 });
    expect(again.result.isError).toBe(true);
    expect(again.text).toMatch(/not found/i);
  });

  it('confirms a batch in one commit and identifies unavailable rows', async () => {
    const h = harness();
    const second = crypto.randomUUID(), missing = crypto.randomUUID();
    h.stored().positions.push({ ...cash(), id: second });
    const { data } = await h.tool('confirm_positions', { ids: [cashId, second, missing, second] });
    expect(data).toMatchObject({ confirmed: [cashId, second], failed: [{ id: missing }] });
    expect(h.calls.filter(name => name === 'commit_portfolio')).toHaveLength(1);
    expect(h.stored().snapshots).toHaveLength(1);
    expect(h.stored().positions.every(row => row.version === cash().version + 1)).toBe(true);
  });

  it('creates an account and confirms balances', async () => {
    const h = harness();
    const { data } = await h.tool('save_account', { name: 'Broker', kind: 'broker' });
    expect(data.account).toMatchObject({ name: 'Broker', kind: 'broker', sync: 'manual', valueUsd: '0.00' });
    const confirmed = await h.tool('confirm_positions', { ids: [cashId] });
    expect(confirmed.data.confirmed).toEqual([cashId]);
    expect(h.stored().positions[0].observedAt).not.toBe('2026-11-01T10:00:00.000Z');
  });

  it('gives a read-only token only read tools and refuses writes', async () => {
    const h = harness();
    const list = await (await h.modern('tools/list', {}, readToken)).json();
    const names = list.result.tools.map((tool: { name: string }) => tool.name);
    expect(names).toEqual(['get_portfolio', 'get_history', 'find_instruments', 'export_portfolio']);
    const refused = await (await h.modern('tools/call', { name: 'save_position', arguments: { id: cashId, quantity: '1' } }, readToken)).json();
    expect(refused.error).toMatchObject({ code: -32602, message: expect.stringMatching(/read-only/) });
    expect(h.stored().version).toBe(3);
  });

  it('summarizes value history and exports CSV', async () => {
    const h = harness();
    await h.tool('save_position', { id: cashId, quantity: '2000' });
    const history = await h.tool('get_history', { from: '2020-01-01' });
    expect(history.data).toMatchObject({ snapshots: 1, end: { valueUsd: '2200.00' } });
    const csv = await h.tool('export_portfolio', { format: 'csv' });
    expect(csv.data.content).toContain('Savings bank');
  });

  it('excludes unscaled private securities from automatic CSV selection', async () => {
    const h = harness();
    const csv = 'account_name,account_kind,asset_type,asset_id,symbol,exchange,currency,quantity,valuation_mode,unit_price,total_value,direction,chain_id,contract_address,protocol,observed_at,note\nSavings bank,bank,equity,,ABC,LSE,USD,100,manual_price,200,,asset,,,,2026-10-01T00:00:00Z,';
    const preview = await h.tool('import_positions_csv', { csv });
    expect(preview.data.rows[0].priceScaleWarning).toContain('20000 USD');
    expect((await h.tool('import_positions_csv', { csv, confirm: true })).result.isError).toBe(true);
    expect(h.stored().version).toBe(3);
  });

  it('previews a CSV import before adding rows', async () => {
    const h = harness();
    const { content } = (await h.tool('export_portfolio', { format: 'csv' })).data;
    const preview = await h.tool('import_positions_csv', { csv: content });
    expect(preview.data).toMatchObject({ preview: true, issues: [], rows: [expect.objectContaining({ possibleDuplicate: true })] });
    expect(h.stored().version).toBe(3);
    const imported = await h.tool('import_positions_csv', { csv: content, confirm: true, rows: [preview.data.rows[0].row] });
    expect(imported.data.imported).toBe(1);
    expect(h.stored().positions).toHaveLength(2);
  });

  it('finds stocks and known coins', async () => {
    const h = harness();
    const { data } = await h.tool('find_instruments', { query: 'bit' });
    expect(data.results).toEqual(expect.arrayContaining([expect.objectContaining({ coin: 'bitcoin', symbol: 'BTC' })]));
    const stocks = await h.tool('find_instruments', { query: 'Apple', type: 'stock' });
    expect(stocks.data.results).toEqual([expect.objectContaining({ type: 'stock', symbol: 'AAPL', marketPrice: true })]);
  });
});

describe('access token management in the app', () => {
  it('returns a new secret once and stores only its hash', async () => {
    const writes: { name: string; body: Record<string, unknown> }[] = [];
    const handler = stubHandler(config, async (input, init) => {
      const name = new URL(String(input)).pathname.split('/').at(-1)!;
      if (name === 'user') return Response.json({ id: owner });
      if (name === 'resolve_session') return Response.json({ ownerId: owner });
      const body = JSON.parse(String(init?.body ?? '{}'));
      writes.push({ name, body });
      return Response.json(name === 'create_agent_token' ? { id: 'token', name: body.p_name, access: body.p_access, hint: body.p_token_hint } : []);
    });
    const call = (body: unknown) => handler(new Request('https://edge.example', { method: 'POST', headers: { cookie: SESSION.cookie }, body: JSON.stringify(body) }));
    const response = await call({ action: 'create_agent_token', name: ' Claude ', access: 'read' });
    expect(response.status).toBe(200);
    const { secret, token } = await response.json();
    expect(secret).toMatch(/^ptk_[\da-f]{64}$/);
    const created = writes.find(write => write.name === 'create_agent_token')!.body;
    expect(created).toEqual({ p_owner_id: owner, p_name: 'Claude', p_access: 'read', p_token_hash: hash(secret), p_token_hint: secret.slice(-4) });
    expect(JSON.stringify(writes)).not.toContain(secret);
    expect(token).toMatchObject({ name: 'Claude', access: 'read' });
    expect((await call({ action: 'create_agent_token', name: 'x', access: 'admin' })).status).toBe(400);
    expect((await call({ action: 'revoke_agent_token', id: 'nope' })).status).toBe(400);
  });
});

describe('isolation between owners', () => {
  it('never reads or changes another owner’s portfolio, whatever ids or owner fields the agent sends', async () => {
    const victim = '55555555-5555-4555-8555-555555555555';
    const victimAccount = '66666666-6666-4666-8666-666666666666';
    const victimPosition = '77777777-7777-4777-8777-777777777777';
    const portfolios: Record<string, StoredPortfolio> = {
      [owner]: { accounts: [bank()], positions: [cash()], instruments: [], quotes: [eurRate()], observations: [], snapshots: [], settings: { timezone: 'UTC', observationStartedAt: null }, version: 3 },
      [victim]: { accounts: [{ ...bank(), id: victimAccount, ownerId: victim, name: 'Victim private bank' }], positions: [{ ...cash(), id: victimPosition, ownerId: victim, accountId: victimAccount, name: 'Victim savings' }], instruments: [], quotes: [eurRate()], observations: [], snapshots: [], settings: { timezone: 'UTC', observationStartedAt: null }, version: 9 }
    };
    const victimBefore = structuredClone(portfolios[victim]);
    const owners: unknown[] = [];
    const handler = stubHandler(config, async (input, init) => {
      const name = new URL(String(input)).pathname.split('/').at(-1)!;
      const body = JSON.parse(String(init?.body ?? '{}'));
      if ('p_owner_id' in body) owners.push(body.p_owner_id);
      if (name === 'resolve_agent_token') return Response.json(body.p_token_hash === hash(writeToken) ? { id: 'token', ownerId: owner, access: 'write' } : null);
      const stored = portfolios[body.p_owner_id];
      if (name === 'get_portfolio') return Response.json(structuredClone(stored));
      if (name === 'resolve_session') return Response.json({ ownerId: owner });
      if (name === 'get_refresh_status' || name === 'get_operation_result') return Response.json(null);
      if (name === 'acquire_refresh') return Response.json({ status: 'running', runId: 'run' });
      if (name === 'commit_portfolio') {
        portfolios[body.p_owner_id] = { ...stored, ...body.p_state, snapshots: [...stored.snapshots, body.p_snapshot], version: stored.version + 1 };
        return Response.json({ version: stored.version + 1 });
      }
      return Response.json({ message: `unexpected ${name}` }, { status: 500 });
    });
    const smuggled = { ownerId: victim, owner_id: victim, p_owner_id: victim };
    const calls: [string, Record<string, unknown>][] = [
      ['get_portfolio', { ...smuggled }], ['get_portfolio', { accountId: victimAccount, includeArchived: true, includeClosed: true }],
      ['get_history', { from: '2000-01-01', ...smuggled }], ['export_portfolio', { format: 'csv', ...smuggled }],
      ['save_position', { id: victimPosition, quantity: '1', ...smuggled }], ['save_position', { accountId: victimAccount, type: 'cash', quantity: '1' }],
      ['close_position', { id: victimPosition }], ['confirm_positions', { ids: [victimPosition] }],
      ['save_account', { id: victimAccount, name: 'Taken' }], ['archive_account', { id: victimAccount }], ['archive_account', { id: victimAccount, restore: true }],
      ['delete_account', { id: victimAccount, expectedVersion: 3 }], ['refresh_prices', { accountId: victimAccount }],
      ['import_positions_csv', { csv: 'account_name,account_kind,asset_type,asset_id,symbol,exchange,currency,quantity,valuation_mode,unit_price,total_value,direction,chain_id,contract_address,protocol,observed_at,note\nVictim private bank,bank,cash,,,,EUR,5,fx,,,asset,,,,2026-11-01T00:00:00Z,', confirm: true }]
    ];
    for (const [name, args] of calls) {
      const response = await handler(new Request(base, { method: 'POST', headers: { authorization: `Bearer ${writeToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }));
      const text = await response.text();
      expect(text, name).not.toMatch(/Victim/);
      const result = JSON.parse(text).result;
      if (name === 'confirm_positions') expect(result.structuredContent.confirmed).toEqual([]);
      else if (!['get_portfolio', 'get_history', 'export_portfolio', 'refresh_prices'].includes(name) || (name === 'get_portfolio' && args.accountId)) expect(result.isError, name).toBe(true);
    }
    expect(owners.length).toBeGreaterThan(10);
    expect(new Set(owners)).toEqual(new Set([owner]));
    expect(portfolios[victim]).toEqual(victimBefore);
  });
});
