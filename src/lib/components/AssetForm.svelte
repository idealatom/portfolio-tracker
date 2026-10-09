<script lang="ts">
  import { untrack } from 'svelte';
  import { validatePosition } from '#lib/domain/index.ts';
  import type { Position, PortfolioData, AssetType } from '#lib/domain/types.ts';
  import { chains, currencies } from '#lib/catalog.ts';
  import { assetLabels, dateInput, modeLabels, englishValidation } from './display';
  let { position, accountId, data, ownerId, busy, offline = false, onsave, oncancel }: { position?: Position; accountId?: string; data: PortfolioData; ownerId: string; busy: boolean; offline?: boolean; onsave: (position: Position) => Promise<void>; oncancel: () => void } = $props();
  const initial = untrack(() => ({ position, ownerId, accountId: accountId ?? data.accounts.find((a) => !a.archived && a.source !== 'debank')?.id ?? '' }));
  let draft = $state<Position>(initial.position ? structuredClone($state.snapshot(initial.position)) : { id: crypto.randomUUID(), ownerId: initial.ownerId, accountId: initial.accountId, instrumentId: null, name: '', assetType: 'cash', kind: 'standard', direction: 'asset', quantity: '', valuationMode: 'fx', currency: 'USD', manualUnitPrice: null, manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: new Date().toISOString(), priceObservedAt: null, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 0 });
  let observed = $state(dateInput(null));
  let unlock = $state(initial.position?.unlockAt?.slice(0, 10) ?? '');
  let error = $state('');
  let privateIdentity = $state(initial.position?.privateInstrument ? initial.position.privateInstrument.contractAddress ? 'erc20' : initial.position.privateInstrument.native ? 'native' : initial.position.privateInstrument.exchange ? 'equity' : 'provider' : 'generic');
  let symbol = $state(initial.position?.privateInstrument?.symbol ?? '');
  let exchange = $state(initial.position?.privateInstrument?.exchange ?? '');
  let contract = $state(initial.position?.privateInstrument?.contractAddress ?? '');
  let providerId = $state(initial.position?.privateInstrument?.providerId ?? '');
  let quoteUnitFactor = $state(initial.position?.privateInstrument?.quoteUnitFactor ?? '1');
  const breakdownFields = [{ key: 'supplyUsd', label: 'Supply' }, { key: 'debtUsd', label: 'Debt' }, { key: 'rewardsUsd', label: 'Rewards' }] as const;
  let cash = $derived(draft.assetType === 'cash' || draft.kind === 'bank_deposit');
  let instruments = $derived(data.instruments.filter((item) => item.assetType === draft.assetType));
  let selectedInstrument = $derived(data.instruments.find((item) => item.id === draft.instrumentId));

  function setType(value: string) {
    draft.kind = value === 'deposits' ? 'bank_deposit' : value === 'defi' ? 'defi' : 'standard';
    draft.assetType = value === 'deposits' ? 'cash' : value === 'defi' ? 'crypto' : value as AssetType;
    draft.instrumentId = null;
    draft.privateInstrument = undefined;
    privateIdentity = ['equity', 'fund'].includes(value) ? 'equity' : value === 'crypto' ? 'provider' : 'generic';
    draft.chainId = null; draft.protocol = null; draft.pool = null; draft.breakdown = undefined;
    draft.valuationMode = draft.assetType === 'cash' ? 'fx' : draft.kind === 'defi' ? 'manual_total' : 'manual_price';
    draft.manualUnitPrice = null; draft.manualTotalValue = null;
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault(); error = '';
    const next: Position = { ...draft, currency: draft.currency.toUpperCase().trim(), observedAt: new Date(observed + 'Z').toISOString(), priceObservedAt: new Date(observed + 'Z').toISOString(), unlockAt: unlock ? new Date(unlock + 'T00:00:00Z').toISOString() : null, quantity: draft.valuationMode === 'manual_total' ? null : draft.quantity, manualUnitPrice: draft.valuationMode === 'manual_price' ? draft.manualUnitPrice : null, manualTotalValue: draft.valuationMode === 'manual_total' ? draft.manualTotalValue : null, stale: false, privateInstrument: !draft.instrumentId && !cash && privateIdentity !== 'generic' ? { id: draft.privateInstrument?.id ?? crypto.randomUUID(), assetType: draft.assetType, name: draft.name, symbol: symbol.trim(), currency: draft.currency.toUpperCase(), quoteUnitFactor, provider: privateIdentity === 'provider' ? 'coingecko' : null, providerId: privateIdentity === 'provider' ? providerId.trim() : null, exchange: privateIdentity === 'equity' ? exchange.trim().toUpperCase() : null, isin: null, chainId: ['erc20', 'native'].includes(privateIdentity) ? draft.chainId : null, contractAddress: privateIdentity === 'erc20' ? contract.trim() : null, native: privateIdentity === 'native', iconUrl: null } : undefined };
    const issues = validatePosition(next, data.instruments);
    if (issues.length) { error = issues.map((issue) => issue.message).join(' '); return; }
    try { await onsave(next); } catch (cause) { error = cause instanceof Error ? cause.message : 'The position could not be saved.'; }
  }
</script>

<form onsubmit={submit} oninvalidcapture={englishValidation} oninput={englishValidation} class="form-stack">
  <div class="form-grid">
    <label>Account<select bind:value={draft.accountId} required><option value="" disabled>Select an account</option>{#each data.accounts.filter((item) => !item.archived && item.source !== 'debank') as item}<option value={item.id}>{item.name}</option>{/each}</select></label>
    <label>Asset type<select value={draft.kind === 'bank_deposit' ? 'deposits' : draft.kind === 'defi' ? 'defi' : draft.assetType} onchange={(event) => setType(event.currentTarget.value)}>{#each Object.entries(assetLabels).filter(([value]) => value !== 'unallocated') as [value, label]}<option {value}>{label}</option>{/each}<option value="defi">DeFi position</option></select></label>
  </div>
  <label>Asset name<input bind:value={draft.name} required maxlength="160" placeholder={cash ? 'Checking balance' : 'Asset or strategy name'} /></label>
  {#if !cash && draft.kind !== 'defi'}
    <label>Instrument<select value={draft.instrumentId ?? ''} onchange={(event) => { draft.instrumentId = event.currentTarget.value || null; if (!draft.instrumentId) { if (draft.valuationMode === 'market') draft.valuationMode = 'manual_price'; privateIdentity = draft.assetType === 'crypto' ? 'provider' : ['equity', 'fund'].includes(draft.assetType) ? 'equity' : 'generic'; } const item = data.instruments.find((i) => i.id === draft.instrumentId); if (item) { draft.currency = item.currency; draft.chainId = item.chainId; if (!draft.name) draft.name = item.name; } }}><option value="">Private manually valued asset</option>{#each instruments as item}<option value={item.id}>{item.name} · {item.symbol} · {item.exchange ?? item.chainId ?? item.provider ?? 'Recorded metadata'} · {item.currency}</option>{/each}</select><small>Choose the exact exchange, currency and network. A symbol alone does not identify an asset. Metadata does not guarantee a live price feed.</small></label>
    {#if selectedInstrument && !data.quotes.some((quote) => quote.instrumentId === selectedInstrument?.id && quote.kind !== 'fx')}<p class="notice">No current market quote is available for this instrument. Manual valuation remains available.</p>{/if}
    {#if selectedInstrument?.contractAddress}<div class="notice"><strong>Contract address</strong><p class="address">{selectedInstrument.contractAddress}</p><small>Network: {selectedInstrument.chainId}</small></div>{/if}
    {#if !draft.instrumentId}
      <label>Instrument identity<select bind:value={privateIdentity}>{#if draft.assetType === 'other'}<option value="generic">Private asset name only</option>{/if}{#if draft.assetType === 'crypto'}<option value="erc20">ERC-20 token — network & contract</option><option value="native">Native network asset</option><option value="provider">Crypto provider ID</option>{/if}{#if draft.assetType === 'equity' || draft.assetType === 'fund'}<option value="equity">Listed security — exchange & symbol</option>{/if}</select></label>
      {#if privateIdentity !== 'generic'}<label>Symbol<input bind:value={symbol} required maxlength="32" placeholder={privateIdentity === 'equity' ? 'AAPL' : 'ETH'} /></label>{/if}
      {#if privateIdentity === 'erc20' || privateIdentity === 'native'}<label>Network / chain ID<input bind:value={draft.chainId} list="evm-networks" required pattern="[0-9]+" placeholder="1" /></label><datalist id="evm-networks">{#each chains as chain}<option value={chain.id}>{chain.name}</option>{/each}</datalist>{/if}
      {#if privateIdentity === 'erc20'}<label>Full contract address<input bind:value={contract} required pattern={'0x[a-fA-F0-9]{40}'} class="monospace" placeholder="0x…" spellcheck="false" /></label>{:else if privateIdentity === 'native'}<p class="notice">Native asset. No ERC-20 contract address is used.</p>{/if}
      {#if privateIdentity === 'equity'}<div class="form-grid"><label>Exchange / MIC<input bind:value={exchange} required maxlength="20" placeholder="XNAS" list="exchanges" /></label><label>Quote unit factor<input bind:value={quoteUnitFactor} required inputmode="decimal" placeholder="1" /><small>1 for major currency units; 0.01 for cents.</small></label></div><datalist id="exchanges"><option value="XNAS">Nasdaq</option><option value="XNYS">NYSE</option><option value="XHKG">Hong Kong</option><option value="XSHG">Shanghai / STAR</option><option value="XSHE">Shenzhen</option></datalist>{/if}
      {#if privateIdentity === 'provider'}<label>Exact CoinGecko ID<input bind:value={providerId} required placeholder="bitcoin" /><small>This records identity only. A private manual asset keeps its manual price.</small></label>{/if}
    {/if}
  {/if}
  <div class="form-grid">
    <label>Direction<select bind:value={draft.direction}><option value="asset">Asset</option><option value="liability">Liability / debt</option></select></label>
    <label>Currency<input bind:value={draft.currency} required pattern={'[A-Za-z]{3}'} maxlength="3" placeholder="USD" list="common-currencies" style="text-transform: uppercase" /></label>
  </div>
  <datalist id="common-currencies">{#each currencies as currency}<option value={currency.code}>{currency.name}</option>{/each}</datalist>
  {#if cash}
    <label>Confirmed balance<input bind:value={draft.quantity} required inputmode="decimal" placeholder="0.00" /><small>Converted using the shared FX rate. A missing rate leaves this balance unvalued.</small></label>
  {:else}
    <label>Valuation method<select bind:value={draft.valuationMode}><option value="manual_price">{modeLabels.manual_price}</option><option value="manual_total">{modeLabels.manual_total}</option>{#if selectedInstrument?.provider && selectedInstrument?.providerId}<option value="market">{modeLabels.market}</option>{/if}</select></label>
    {#if draft.valuationMode !== 'manual_total'}<label>Confirmed quantity<input bind:value={draft.quantity} required inputmode="decimal" placeholder="0" /></label>{/if}
    {#if draft.valuationMode === 'manual_price'}<label>Unit price ({draft.currency.toUpperCase()})<input bind:value={draft.manualUnitPrice} required inputmode="decimal" placeholder="0.00" /></label>{/if}
    {#if draft.valuationMode === 'manual_total'}<label>Total value ({draft.currency.toUpperCase()})<input bind:value={draft.manualTotalValue} required inputmode="decimal" placeholder="0.00" /><small>Enter the total, not a unit price. Debt is entered as a positive amount.</small></label>{/if}
  {/if}
  {#if draft.kind === 'defi'}
    <div class="form-grid"><label>Network / chain ID<input bind:value={draft.chainId} placeholder="1" /></label><label>Protocol<input bind:value={draft.protocol} required placeholder="Aave" /></label></div>
    <label>Pool or strategy<input bind:value={draft.pool} placeholder="Optional" /></label>
    <details class="form-details"><summary>Optional USD breakdown</summary><div class="form-stack">{#each breakdownFields as field}<label>{field.label} (USD)<input value={draft.breakdown?.[field.key] ?? ''} inputmode="decimal" placeholder="Not provided" oninput={(event) => { draft.breakdown ??= { supplyUsd: null, debtUsd: null, rewardsUsd: null }; draft.breakdown[field.key] = event.currentTarget.value || null; }} /></label>{/each}<p class="muted">These values explain the net position and are not added to it.</p></div></details>
  {/if}
  <label>Balance confirmed at (UTC)<input type="datetime-local" bind:value={observed} required /></label>
  {#if draft.kind === 'bank_deposit'}<p class="notice">Enter the confirmed deposit balance. Future or unpaid interest is not added automatically.</p>{/if}
  <details class="form-details"><summary>Notes & withdrawal information</summary><div class="form-stack"><label>Note<textarea bind:value={draft.note} rows="3" maxlength="4000" placeholder="Optional context for this observation"></textarea></label><label>{draft.kind === 'bank_deposit' ? 'Maturity date' : 'Unlock date'}<input type="date" bind:value={unlock} /></label><label>Withdrawal restrictions<input bind:value={draft.withdrawalRestriction} maxlength="1000" placeholder="Optional" /></label></div></details>
  {#if offline}<p class="notice warning" role="status">You’re offline. Reconnect before saving.</p>{/if}
  {#if error}<p class="form-error" role="alert">{error}</p>{/if}
  <div class="form-actions"><button type="button" class="button secondary" onclick={oncancel}>Cancel</button><button class="button primary" disabled={busy || offline}>{busy ? 'Saving…' : position ? 'Save changes' : 'Add asset'}</button></div>
</form>
