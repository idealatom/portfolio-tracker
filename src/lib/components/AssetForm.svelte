<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { Decimal, evaluatePosition, formatMoney, validatePosition } from '#lib/domain/index.ts';
  import type { Position, PortfolioData, AssetType } from '#lib/domain/types.ts';
  import { chains, currencies } from '#lib/catalog.ts';
  import { assetCategory, assetLabels, dateInput, modeLabels, englishValidation } from './display';
  import { portfolio } from '#lib/client/portfolio.svelte.ts';
  import type { StockSearchResult } from '#lib/server/stocks.ts';
  import SearchSelect from './SearchSelect.svelte';
  import ContractAddress from './ContractAddress.svelte';
  import DecimalInput from './DecimalInput.svelte';
  import { accountIconUrl } from '#lib/shared/icon-origins.ts';
  let { position, accountId, data, ownerId, busy, offline = false, onsave, oncancel, dirty = $bindable(false) }: { position?: Position; accountId?: string; data: PortfolioData; ownerId: string; busy: boolean; offline?: boolean; onsave: (position: Position) => Promise<void>; oncancel: () => void; dirty?: boolean } = $props();
  const initial = untrack(() => ({ position, ownerId, accountId: accountId ?? data.accounts.find((a) => !a.archived && a.source !== 'debank')?.id ?? '' }));
  let draft = $state<Position>(initial.position ? structuredClone($state.snapshot(initial.position)) : { id: crypto.randomUUID(), ownerId: initial.ownerId, accountId: initial.accountId, instrumentId: null, name: '', assetType: 'cash', kind: 'standard', direction: 'asset', quantity: '', valuationMode: 'fx', currency: 'USD', manualUnitPrice: null, manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: new Date().toISOString(), priceObservedAt: null, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 0 });
  let observed = $state(dateInput(initial.position?.observedAt));
  let unlock = $state(initial.position?.unlockAt?.slice(0, 10) ?? '');
  let availability = $state(initial.position?.unlockAt ? 'dated' : initial.position?.locked ? 'unknown' : 'available');
  let error = $state('');
  let privateIdentity = $state(initial.position?.privateInstrument ? initial.position.privateInstrument.contractAddress ? 'erc20' : initial.position.privateInstrument.native ? 'native' : initial.position.privateInstrument.exchange ? 'equity' : 'provider' : 'generic');
  let symbol = $state(initial.position?.privateInstrument?.symbol ?? '');
  let exchange = $state(initial.position?.privateInstrument?.exchange ?? '');
  let contract = $state(initial.position?.privateInstrument?.contractAddress ?? '');
  let providerId = $state(initial.position?.privateInstrument?.providerId ?? '');
  let quoteUnitFactor = $state(initial.position?.privateInstrument?.quoteUnitFactor ?? '1');
  let identity = $derived(JSON.stringify([draft.instrumentId, privateIdentity, symbol, exchange, contract, providerId, quoteUnitFactor, draft.chainId]));
  let observationFields = $derived(JSON.stringify([draft.quantity, draft.manualUnitPrice, draft.manualTotalValue, draft.currency, draft.valuationMode, draft.assetType, draft.direction, draft.valuationMode === 'market' && !draft.instrumentId ? draft.entryPrice : null, identity]));
  const initialObservation = untrack(() => observationFields);
  const initialIdentity = untrack(() => identity);
  let previousObservation = initialObservation;
  const initialFields = untrack(() => JSON.stringify([draft, observed, unlock, availability, identity]));
  $effect(() => { dirty = JSON.stringify([draft, observed, unlock, availability, identity]) !== initialFields; });
  $effect(() => {
    if (observationFields !== previousObservation) {
      previousObservation = observationFields;
      observed = dateInput(null);
    }
  });
  const breakdownFields = [{ key: 'supplyUsd', label: 'Supply' }, { key: 'debtUsd', label: 'Debt' }, { key: 'rewardsUsd', label: 'Rewards' }] as const;
  let cash = $derived(draft.assetType === 'cash' || draft.kind === 'bank_deposit');
  let instruments = $derived(data.instruments.filter((item) => item.assetType === draft.assetType));
  let selectedInstrument = $derived(data.instruments.find((item) => item.id === draft.instrumentId));
  let stock = $derived(assetCategory(draft.assetType) === 'equity');
  let automaticStock = $derived(stock && draft.valuationMode === 'market');
  let stockResults = $state<StockSearchResult[]>([]);
  let searching = $state(false);
  let loadingQuote = $state(false);
  let stockError = $state('');
  let searchTimer: ReturnType<typeof setTimeout>;
  let searchRequest = 0;
  let quoteRequest = 0;
  let stockOptions = $derived([
    ...(selectedInstrument && !stockResults.some(item => item.symbol === selectedInstrument?.providerId) ? [{ value: selectedInstrument.providerId ?? selectedInstrument.symbol, label: `${selectedInstrument.symbol} · ${selectedInstrument.name} · ${selectedInstrument.exchange ?? selectedInstrument.currency}` }] : []),
    ...stockResults.map(item => ({ value: item.symbol, label: `${item.symbol} · ${item.name} · ${item.exchange ?? 'Exchange unavailable'}` }))
  ]);
  let stockPrice = $derived(automaticStock && selectedInstrument ? evaluatePosition({ ...draft, entryPrice: undefined, feePercent: undefined, profitFeePercent: undefined, quantity: '1' }, data.instruments, data.quotes) : null);
  onDestroy(() => { clearTimeout(searchTimer); searchRequest++; quoteRequest++; });

  function searchStocks(query: string) {
    clearTimeout(searchTimer);
    const request = ++searchRequest;
    stockError = '';
    stockResults = [];
    searching = !!query.trim();
    if (!query.trim()) return;
    searchTimer = setTimeout(async () => {
      try { const results = await portfolio.searchStocks(query.trim()); if (request === searchRequest) stockResults = results; }
      catch (cause) { if (request === searchRequest) stockError = cause instanceof Error ? cause.message : 'Search is unavailable. Try again.'; }
      finally { if (request === searchRequest) searching = false; }
    }, 250);
  }

  async function selectStock(symbol: string) {
    const request = ++quoteRequest;
    const previousName = selectedInstrument?.name;
    stockError = '';
    if (!symbol) { draft.instrumentId = null; draft.privateInstrument = undefined; loadingQuote = false; return; }
    loadingQuote = true;
    try {
      const item = await portfolio.loadStock(symbol);
      if (request !== quoteRequest) return;
      draft.instrumentId = item.id;
      draft.privateInstrument = undefined;
      draft.assetType = item.assetType;
      if (!draft.entryPrice) draft.currency = item.currency;
      if (!draft.name || draft.name === previousName) draft.name = item.name;
    } catch (cause) { if (request === quoteRequest) stockError = cause instanceof Error ? cause.message : 'The quote could not be loaded. Try again.'; }
    finally { if (request === quoteRequest) loadingQuote = false; }
  }

  function setType(value: string) {
    quoteRequest++; searchRequest++; clearTimeout(searchTimer);
    stockResults = []; stockError = ''; searching = false; loadingQuote = false;
    draft.kind = value === 'deposits' ? 'bank_deposit' : value === 'defi' ? 'defi' : 'standard';
    draft.assetType = value === 'deposits' ? 'cash' : value === 'defi' ? 'crypto' : value as AssetType;
    draft.instrumentId = null;
    draft.privateInstrument = undefined;
    privateIdentity = ['equity', 'fund'].includes(value) ? 'equity' : value === 'crypto' ? 'provider' : 'generic';
    draft.chainId = null; draft.protocol = null; draft.pool = null; draft.breakdown = undefined;
    draft.valuationMode = draft.assetType === 'cash' ? 'fx' : value === 'equity' ? 'market' : draft.kind === 'defi' ? 'manual_total' : 'manual_price';
    if (value === 'equity' && !position) draft.direction = 'asset';
    draft.manualUnitPrice = null; draft.manualTotalValue = null;
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault(); error = '';
    if (automaticStock && loadingQuote) { error = 'Wait for the ticker price to load.'; return; }
    const unchangedObservation = initial.position && observationFields === initialObservation && observed === dateInput(initial.position.observedAt);
    const observedAt = unchangedObservation ? initial.position!.observedAt : new Date(observed + 'Z').toISOString();
    const priceChanged = !initial.position || identity !== initialIdentity || (['manualUnitPrice', 'manualTotalValue', 'currency', 'valuationMode'] as const).some(key => draft[key] !== initial.position![key]) || automaticStock && !draft.instrumentId && draft.entryPrice !== initial.position.entryPrice;
    const next: Position = { ...draft, currency: draft.currency.toUpperCase().trim(), observedAt, priceObservedAt: priceChanged ? observedAt : initial.position!.priceObservedAt ?? (unchangedObservation ? null : initial.position!.observedAt), locked: availability !== 'available', unlockAt: availability === 'dated' && unlock ? new Date(unlock + 'T00:00:00Z').toISOString() : null, quantity: draft.valuationMode === 'manual_total' && !draft.entryPrice ? null : draft.quantity, manualUnitPrice: draft.valuationMode === 'manual_price' ? draft.manualUnitPrice : null, manualTotalValue: draft.valuationMode === 'manual_total' ? draft.manualTotalValue : null, stale: unchangedObservation ? draft.stale : false, privateInstrument: !automaticStock && !draft.instrumentId && !cash && privateIdentity !== 'generic' ? { id: draft.privateInstrument?.id ?? crypto.randomUUID(), assetType: draft.assetType, name: draft.name, symbol: symbol.trim(), currency: draft.currency.toUpperCase(), quoteUnitFactor, provider: privateIdentity === 'provider' ? 'coingecko' : null, providerId: privateIdentity === 'provider' ? providerId.trim() : null, exchange: privateIdentity === 'equity' ? exchange.trim().toUpperCase() : null, isin: null, chainId: ['erc20', 'native'].includes(privateIdentity) ? draft.chainId : null, contractAddress: privateIdentity === 'erc20' ? contract.trim() : null, native: privateIdentity === 'native', iconUrl: null } : undefined };
    const issues = validatePosition(next, data.instruments);
    if (issues.length) { error = issues.map((issue) => issue.message).join(' '); return; }
    try { await onsave(next); } catch (cause) { error = cause instanceof Error ? cause.message : 'The position could not be saved.'; }
  }
</script>

{#snippet currencySelect()}
  <SearchSelect label="Currency" bind:value={draft.currency} resetValue={automaticStock ? selectedInstrument?.currency ?? 'USD' : 'USD'} required options={currencies.map(currency => ({ value: currency.code, label: `${currency.code} · ${currency.name}`, currency: currency.code }))} />
{/snippet}
{#snippet directionSelect()}
  <SearchSelect label="Direction" bind:value={draft.direction} options={[{ value: 'asset', label: 'Asset' }, { value: 'liability', label: 'Liability / debt' }]} />
{/snippet}

<form onsubmit={submit} oninvalidcapture={englishValidation} oninput={englishValidation} class="form-stack">
  <div class="form-grid">
    <SearchSelect label="Account" bind:value={draft.accountId} required placeholder="Select an account" options={data.accounts.filter((item) => !item.archived && item.source !== 'debank').map((item) => ({ value: item.id, label: item.name, iconUrl: accountIconUrl(item.websiteUrl) }))} />
    <SearchSelect label="Asset type" value={draft.kind === 'bank_deposit' ? 'deposits' : draft.kind === 'defi' ? 'defi' : assetCategory(draft.assetType)} onchange={setType} options={[...Object.entries(assetLabels).filter(([value]) => value !== 'unallocated').map(([value, label]) => ({ value, label })), { value: 'defi', label: 'DeFi position' }]} />
  </div>
  <label>Asset name<input bind:value={draft.name} required maxlength="160" placeholder={cash ? 'Checking balance' : stock ? 'Company or holding name' : 'Asset or strategy name'} /></label>
  {#if automaticStock}
    {#if draft.direction === 'liability' || position?.direction === 'liability'}{@render directionSelect()}{/if}
    <SearchSelect label="Ticker or company" value={selectedInstrument?.providerId ?? selectedInstrument?.symbol ?? ''} options={stockOptions} onquery={searchStocks} onchange={selectStock} disabled={offline} placeholder="Optional — search ticker or company name" />
    {#if selectedInstrument && draft.entryPrice}<button type="button" class="text-link" onclick={() => selectStock('')}>Use entry price instead</button>{/if}
    {#if searching || loadingQuote}<p class="muted" role="status">{loadingQuote ? 'Loading the latest price…' : 'Searching…'}</p>{/if}
    {#if stockError}<p class="form-error" role="alert">{stockError}</p>{/if}
    <div class="form-grid">
      <label>Amount<DecimalInput bind:value={draft.quantity} required placeholder="0" /></label>
      {@render currencySelect()}
    </div>
    {#if selectedInstrument}<div class="notice"><strong>Price: {stockPrice?.unitPrice != null ? formatMoney(new Decimal(stockPrice.unitPrice).times(stockPrice.quoteUnitFactor).toFixed(), draft.currency) : 'Unavailable'}</strong><p>Latest available market quote. Prices may be delayed.{#if stockPrice?.stale} The quote is older than one day.{/if}</p></div>{/if}
  {:else}
  {#if stock}<p class="notice">This holding uses a manual valuation. <button type="button" class="text-link" onclick={() => { draft.valuationMode = 'market'; draft.instrumentId = null; }}>Choose a ticker for automatic prices</button></p>{/if}
  {#if !cash && draft.kind !== 'defi'}
    <SearchSelect label="Instrument" value={draft.instrumentId ?? ''} onchange={(value) => { draft.instrumentId = value || null; if (!draft.instrumentId) { if (draft.valuationMode === 'market') draft.valuationMode = 'manual_price'; privateIdentity = draft.assetType === 'crypto' ? 'provider' : ['equity', 'fund'].includes(draft.assetType) ? 'equity' : 'generic'; } const item = data.instruments.find((i) => i.id === draft.instrumentId); if (item) { if (!draft.entryPrice) draft.currency = item.currency; draft.chainId = item.chainId; if (!draft.name) draft.name = item.name; } }} options={[{ value: '', label: 'Private manually valued asset' }, ...instruments.map((item) => ({ value: item.id, label: `${item.name} · ${item.symbol} · ${item.exchange ?? item.chainId ?? item.provider ?? 'Recorded metadata'} · ${item.currency}` }))]} />
    <small class="muted">Choose the exact exchange, currency and network. A symbol alone does not identify an asset. Metadata does not guarantee a live price feed.</small>
    {#if selectedInstrument && !data.quotes.some((quote) => quote.instrumentId === selectedInstrument?.id && quote.kind !== 'fx')}<p class="notice">No current market quote is available for this instrument. Manual valuation remains available.</p>{/if}
    {#if selectedInstrument?.contractAddress}<div class="notice"><strong>Contract address</strong><ContractAddress address={selectedInstrument.contractAddress} chainId={selectedInstrument.chainId} /><small>Network: {selectedInstrument.chainId}</small></div>{/if}
    {#if !draft.instrumentId}
      <SearchSelect label="Instrument identity" bind:value={privateIdentity} options={draft.assetType === 'other' ? [{ value: 'generic', label: 'Private asset name only' }] : draft.assetType === 'crypto' ? [{ value: 'erc20', label: 'ERC-20 token — network & contract' }, { value: 'native', label: 'Native network asset' }, { value: 'provider', label: 'Crypto provider ID' }] : [{ value: 'equity', label: 'Listed security — exchange & symbol' }]} />
      {#if privateIdentity !== 'generic'}<label>Symbol<input bind:value={symbol} required maxlength="32" placeholder={privateIdentity === 'equity' ? 'AAPL' : 'ETH'} /></label>{/if}
      {#if privateIdentity === 'erc20' || privateIdentity === 'native'}<label>Network / chain ID<input bind:value={draft.chainId} list="evm-networks" required pattern="[0-9]+" placeholder="1" /></label><datalist id="evm-networks">{#each chains as chain}<option value={chain.id}>{chain.name}</option>{/each}</datalist>{/if}
      {#if privateIdentity === 'erc20'}<label>Full contract address<input bind:value={contract} required pattern={'0x[a-fA-F0-9]{40}'} class="monospace" placeholder="0x…" spellcheck="false" /></label>{#if /^0x[\da-fA-F]{40}$/.test(contract)}<ContractAddress address={contract} chainId={draft.chainId} />{/if}{:else if privateIdentity === 'native'}<p class="notice">Native asset. No ERC-20 contract address is used.</p>{/if}
      {#if privateIdentity === 'equity'}<div class="form-grid"><label>Exchange / MIC<input bind:value={exchange} required maxlength="20" placeholder="XNAS" list="exchanges" /></label><label>Quote unit factor<DecimalInput bind:value={quoteUnitFactor} required placeholder="1" /><small>1 for major currency units; 0.01 for cents.</small></label></div><datalist id="exchanges"><option value="XNAS">Nasdaq</option><option value="XNYS">NYSE</option><option value="XHKG">Hong Kong</option><option value="XSHG">Shanghai / STAR</option><option value="XSHE">Shenzhen</option></datalist>{/if}
      {#if privateIdentity === 'provider'}<label>Exact CoinGecko ID<input bind:value={providerId} required placeholder="bitcoin" /><small>This records identity only. A private manual asset keeps its manual price.</small></label>{/if}
    {/if}
  {/if}
  <div class="form-grid">
    {@render directionSelect()}
    {@render currencySelect()}
  </div>
  {#if cash}
    <label>Confirmed balance<DecimalInput bind:value={draft.quantity} required /><small>Converted using the shared FX rate. A missing rate leaves this balance unvalued.</small></label>
  {:else}
    <SearchSelect label="Valuation method" bind:value={draft.valuationMode} options={(['manual_price', 'manual_total', ...(selectedInstrument?.provider && selectedInstrument?.providerId ? ['market'] as const : [])] as const).map((value) => ({ value, label: modeLabels[value] }))} />
    {#if draft.valuationMode !== 'manual_total' || draft.entryPrice}<label>Confirmed quantity<DecimalInput bind:value={draft.quantity} required placeholder="0" /></label>{/if}
    {#if draft.valuationMode === 'manual_price'}<label>Unit price ({draft.currency.toUpperCase()})<DecimalInput bind:value={draft.manualUnitPrice} required /></label>{/if}
    {#if draft.valuationMode === 'manual_total'}<label>Total value ({draft.currency.toUpperCase()})<DecimalInput bind:value={draft.manualTotalValue} required allowNegative={draft.kind === 'defi' && draft.direction === 'asset'} /><small>Enter the total, not a unit price. Debt is entered as a positive amount.</small></label>{/if}
  {/if}
  {/if}
  {#if draft.direction === 'asset' || draft.entryPrice || draft.feePercent || draft.profitFeePercent}
    <details class="form-details" open={automaticStock && !selectedInstrument || !!draft.entryPrice || !!draft.feePercent || !!draft.profitFeePercent}>
      <summary>Entry price & exit commissions</summary>
      <div class="form-stack">
        <label>Entry price per unit<DecimalInput bind:value={() => draft.entryPrice ?? '', value => draft.entryPrice = value || undefined} required={automaticStock && !selectedInstrument || !!draft.feePercent || !!draft.profitFeePercent} placeholder="Optional" /><small>In {draft.currency}. Used to calculate invested capital and as the price before a market quote is available.</small></label>
        <div class="form-grid">
          <label>General commission (%)<DecimalInput bind:value={() => draft.feePercent ?? '', value => draft.feePercent = value || undefined} placeholder="None" /><small>Of the invested amount, deducted at exit.</small></label>
          <label>Profit commission (%)<DecimalInput bind:value={() => draft.profitFeePercent ?? '', value => draft.profitFeePercent = value || undefined} placeholder="None" /><small>Of positive gains, before the general commission.</small></label>
        </div>
        <p class="muted">Leave commissions blank when there are none. Portfolio value includes any exit commissions.</p>
      </div>
    </details>
  {/if}
  {#if draft.kind === 'defi'}
    <div class="form-grid"><label>Network / chain ID<input bind:value={draft.chainId} placeholder="1" /></label><label>Protocol<input bind:value={draft.protocol} required placeholder="Aave" /></label></div>
    <label>Pool or strategy<input bind:value={draft.pool} placeholder="Optional" /></label>
    <details class="form-details"><summary>Optional USD breakdown</summary><div class="form-stack">{#each breakdownFields as field}<label>{field.label} (USD)<DecimalInput bind:value={() => draft.breakdown?.[field.key] ?? '', value => { draft.breakdown ??= { supplyUsd: null, debtUsd: null, rewardsUsd: null }; draft.breakdown[field.key] = value || null; }} placeholder="Not provided" /></label>{/each}<p class="muted">These values explain the net position and are not added to it.</p></div></details>
  {/if}
  {#if !automaticStock}<label>Balance confirmed at (UTC)<input type="datetime-local" bind:value={observed} required /></label>{/if}
  {#if draft.kind === 'bank_deposit'}<p class="notice">Enter the confirmed deposit balance. Future or unpaid interest is not added automatically.</p>{/if}
  <SearchSelect label="Availability" bind:value={availability} options={[{ value: 'available', label: 'Available' }, { value: 'dated', label: 'Locked until a date' }, { value: 'unknown', label: 'Locked — date unknown' }]} />
  {#if availability === 'dated'}<label>{draft.kind === 'bank_deposit' ? 'Maturity date (UTC)' : 'Unlock date (UTC)'}<input type="date" bind:value={unlock} required /><small>Available from the start of this date (UTC). Included in portfolio value while locked.</small></label>{/if}
  <details class="form-details"><summary>Notes & withdrawal information</summary><div class="form-stack"><label>Note<textarea bind:value={draft.note} rows="3" maxlength="4000" placeholder="Optional context for this observation"></textarea></label><label>Withdrawal restrictions<input bind:value={draft.withdrawalRestriction} maxlength="1000" placeholder="Optional" /></label></div></details>
  {#if offline}<p class="notice warning" role="status">You’re offline. Reconnect before saving.</p>{/if}
  {#if error}<p class="form-error" role="alert">{error}</p>{/if}
  <div class="form-actions"><button type="button" class="button secondary" onclick={oncancel}>Cancel</button><button class="button primary" disabled={busy || offline || loadingQuote || (automaticStock && !draft.instrumentId && !draft.entryPrice)}>{busy ? 'Saving…' : position ? 'Save changes' : 'Add asset'}</button></div>
</form>
