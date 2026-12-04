import { describe, expect, it } from 'vitest';
import { exportPortfolioJson, remapImport, validateImport } from '../../src/lib/domain/transfer.ts';
import { evaluatePortfolio } from '../../src/lib/domain/valuation.ts';
import { applyBridgeSettlement } from '../../src/lib/server/bridge-settlement.ts';
import { bridgeFixture as fixture, address, token, tx, withdrawal, portal, pad, day, time, paid } from '../fixtures/bridge-settlement.ts';

describe('a verified Unichain bridge withdrawal', () => {
  it('restores the receipt with its original DeBank reference and rejects a receipt attached to another wallet', async () => {
    const { state, account, verify } = fixture();
    applyBridgeSettlement(state, await verify(), new Date().toISOString());
    const backup = JSON.parse(exportPortfolioJson(state, account.ownerId));
    const checked = validateImport(backup);
    expect(checked.issues).toEqual([]);
    const restored = remapImport(checked.data!, crypto.randomUUID(), () => crypto.randomUUID());
    const receipt = restored.observations.find(row => row.bridgeSettlement)!;
    expect(receipt.bridgeSettlement?.debankObservationId).toBe(restored.accounts[0].observationId);
    expect(receipt.bridgeSettlement?.transactionHash).toBe(tx);
    expect(evaluatePortfolio(restored).valueUsd).toBe('10');
    backup.observations.find((row: { bridgeSettlement?: unknown }) => row.bridgeSettlement).bridgeSettlement.address = token;
    expect(validateImport(backup).data).toBeNull();
  });

  it('closes the matched claim only once and preserves the historical report and its unitemized remainder', async () => {
    const { state, account, position, verify } = fixture();
    const before = structuredClone(state);
    const verified = await verify();
    expect(state).toEqual(before);
    const observedAt = new Date(time * 1000).toISOString();
    expect(verified).toMatchObject({ observedAt, evidence: { transactionHash: tx, withdrawalHash: withdrawal, previousValueUsd: '125',
      paidQuantity: (parseInt(paid, 16) / 1e8).toString(), debankObservationId: account.observationId } });
    const proof = applyBridgeSettlement(state, verified, new Date().toISOString());
    expect(proof.observedAt).toBe(observedAt);
    expect(state.observations[0]).toEqual(before.observations[0]);
    expect(position).toMatchObject({ closed: true, observationId: proof.id, quantity: '0', version: 2 });
    expect(account).toMatchObject({ totalValueUsd: '10', observationId: before.accounts[0].observationId });
    expect(evaluatePortfolio(state).valueUsd).toBe('10');
    expect(() => applyBridgeSettlement(state, verified, new Date().toISOString())).toThrow('already been reconciled');
    await expect(verify()).rejects.toThrow('open Unichain Bridge position');
  });

  it('retries a source outage on an independent Ethereum endpoint, but never retries a rejected payout', async () => {
    const failed = fixture();
    failed.facts.failPrimary = true;
    expect((await failed.verify()).evidence.transactionHash).toBe(tx);
    expect([...failed.facts.endpoints]).toEqual(['https://eth.drpc.org', 'https://ethereum-rpc.publicnode.com']);
    const denied = fixture();
    denied.payment.topics[2] = '0x' + pad(token);
    await expect(denied.verify()).rejects.toThrow('does not match');
    expect([...denied.facts.endpoints]).toEqual(['https://eth.drpc.org']);
  });

  it('refuses to commit a verified payout over a concurrently updated account', async () => {
    const { state, account, verify } = fixture();
    const verified = await verify();
    account.version++;
    expect(() => applyBridgeSettlement(state, verified, new Date().toISOString())).toThrow('changed');
    expect(state.positions[0].closed).toBe(false);
  });

  type Fixture = ReturnType<typeof fixture>;
  const mutations: [string, (f: Fixture) => void][] = [
    ['different chain', f => { f.facts.network = '0xa'; }], ['unfinalized', f => { f.facts.head = '0xff'; }],
    ['reorg', f => { f.facts.canonical = withdrawal; }], ['preexisting payout', f => { f.facts.time -= 4 * day / 1000; }],
    ['failed tx', f => { f.receipt.status = '0x0'; }], ['another portal', f => { f.receipt.to = address; }],
    ['failed withdrawal', f => { f.exit.data = '0x' + pad('0'); }], ['another bridge', f => { f.payout.address = address; }],
    ['other depositor', f => { f.payout.topics[3] = '0x' + pad(token); }], ['other recipient', f => { f.payment.topics[2] = '0x' + pad(token); }],
    ['different token', f => { f.payment.address = portal; }], ['different payout amount', f => { f.payment.data = '0x' + pad('1'); }],
    ['partial payout', f => { f.position.quantity = '10'; }], ['overly coarse source rounding', f => { f.position.quantity = '0.25'; }],
    ['duplicate token claim', f => { f.state.positions.push({ ...f.position, id: crypto.randomUUID() }); }],
    ['bad dynamic data', f => { f.payout.data = f.payout.data.slice(0, -64) + pad('21'); }],
    ['duplicate transfer', f => { f.receipt.logs.push(f.payment); }], ['ambiguous withdrawals', f => { f.receipt.logs.push(f.exit); }],
    ['removed log', f => { f.exit.removed = true; }], ['invalid decimals', f => { f.facts.decimals = '0x'; }]
  ];
  it.each(mutations)('keeps the position for %s', async (_, mutate) => {
    const scenario = fixture();
    mutate(scenario);
    const before = structuredClone(scenario.state);
    await expect(scenario.verify()).rejects.toThrow();
    expect(scenario.state).toEqual(before);
  });
});
