<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { checkDates, confirmationDays, Decimal, detailDecimal, evaluatePosition, holdingAvailability, newInstrument, newPosition, pricedByHand, pricingChanged, quoteIndex, validatePosition } from '#lib/domain/index.ts';
  import { PRICE_REMINDERS, type Position, type PortfolioData, type AssetType, type Instrument, type PriceReminder } from '#lib/domain/types.ts';
  import { jurisdictionKey } from '#lib/domain/jurisdictions.ts';
  import { chainById, chains, currencies, popularCoins } from '#lib/catalog.ts';
  import { assetCategory, checkedAt, englishValidation, formatMoney, localDay } from './display';
  import { portfolio } from '#lib/client/portfolio.svelte.ts';
  import type { StockSearchResult } from '#lib/server/stocks.ts';
  import SearchSelect from './SearchSelect.svelte';
  import ContractAddress from './ContractAddress.svelte';
  import WebsiteIconField from './WebsiteIconField.svelte';
  import JurisdictionField from './JurisdictionField.svelte';
  import TypeIcon from './TypeIcon.svelte';
  import DecimalInput from './DecimalInput.svelte';
  let { position, accountId, initialType, data, ownerId, busy, offline = false, onsave, oncancel, dirty = $bindable(false) }: { position?: Position; accountId?: string; initialType?: string; data: PortfolioData; ownerId: string; busy: boolean; offline?: boolean; onsave: (position: Position) => Promise<void>; oncancel: () => void; dirty?: boolean } = $props();
  const initial = untrack(() => ({ position, ownerId, type: initialType, accountId: accountId ?? data.accounts.find((a) => !a.archived && a.source === 'manual')?.id ?? '' }));
  let draft = $state<Position>(initial.position ? structuredClone($state.snapshot(initial.position)) : newPosition({ id: crypto.randomUUID(), ownerId: initial.ownerId, accountId: initial.accountId, name: '', quantity: '', observedAt: new Date().toISOString(), version: 0 }));
  // Editing keeps the day the value was last confirmed until a value-defining field changes.
  let checkedOn = $state(localDay(initial.position?.observedAt));
  const initialUnlockDate = initial.position?.unlockAt ? new Date(initial.position.unlockAt).toISOString().slice(0, 10) : '';
  let unlock = $state(initialUnlockDate);
  const unspecified = initial.position && holdingAvailability(initial.position) === 'unknown';
  let availability = $state(unspecified ? '' : initial.position?.unlockAt ? 'dated' : initial.position?.locked ? 'unknown' : 'available');
  let error = $state('');
  let privateIdentity = $state(initial.position?.privateInstrument ? initial.position.privateInstrument.contractAddress ? 'erc20' : initial.position.privateInstrument.native ? 'native' : initial.position.privateInstrument.exchange ? 'equity' : 'provider' : 'generic');
  let symbol = $state(initial.position?.privateInstrument?.symbol ?? '');
  let exchange = $state(initial.position?.privateInstrument?.exchange ?? '');
  let contract = $state(initial.position?.privateInstrument?.contractAddress ?? '');
  let providerId = $state(initial.position?.privateInstrument?.providerId ?? '');
  let quoteUnitFactor = $state(initial.position?.privateInstrument?.quoteUnitFactor ?? '1');
  let identityKey = $derived(JSON.stringify([draft.instrumentId, privateIdentity, symbol, exchange, contract, providerId, quoteUnitFactor, draft.chainId]));
  let observationFields = $derived(JSON.stringify([draft.quantity, draft.manualUnitPrice, draft.manualTotalValue, draft.currency, draft.valuationMode, draft.assetType, draft.direction, draft.valuationMode === 'market' && !draft.instrumentId ? draft.entryPrice : null, identityKey]));
  const breakdownFields = [{ key: 'supplyUsd', label: 'Supply' }, { key: 'debtUsd', label: 'Debt' }, { key: 'rewardsUsd', label: 'Rewards' }] as const;
  const typeOptions = [
    { value: 'cash', label: 'Cash' }, { value: 'deposits', label: 'Deposit' }, { value: 'equity', label: 'Stocks' }, { value: 'crypto', label: 'Crypto' },
    { value: 'private', label: 'Private' }, { value: 'defi', label: 'DeFi' }, { value: 'other', label: 'Other' }
  ];
  const coinInstrument = (coin: typeof popularCoins[number]) => newInstrument({ id: `coingecko:${coin.id}`, assetType: 'crypto', name: coin.name, symbol: coin.symbol, provider: 'coingecko', providerId: coin.id });
  let coin = $state(initial.position?.instrumentId ? `instrument:${initial.position.instrumentId}` : popularCoins.some(item => item.id === initial.position?.privateInstrument?.providerId) && initial.position?.privateInstrument?.provider === 'coingecko' ? initial.position!.privateInstrument!.providerId! : initial.position ? 'custom' : '');
  const startedLocked = !!initial.position && (!!initial.position.unlockAt || !!initial.position.locked);
  const started = initial.position;
  const accountOptions = untrack(() => data.accounts).filter((item) => !item.archived && item.source === 'manual').map((item) => ({ value: item.id, label: item.name, website: item.websiteUrl ?? null }));
  let typeValue = $derived(draft.kind === 'bank_deposit' ? 'deposits' : draft.kind === 'defi' ? 'defi' : assetCategory(draft.assetType));
  let cash = $derived(draft.assetType === 'cash' || draft.kind === 'bank_deposit');
  let isCrypto = $derived(draft.assetType === 'crypto' && draft.kind === 'standard');
  let instruments = $derived(data.instruments.filter((item) => item.assetType === draft.assetType));
  let selectedInstrument = $derived(data.instruments.find((item) => item.id === draft.instrumentId));
  let stock = $derived(assetCategory(draft.assetType) === 'equity');
  let automaticStock = $derived(stock && draft.valuationMode === 'market');
  let showsPriceReminder = $derived(pricedByHand(draft, quoteIndex(data.quotes)));
  let knownCoin = $derived(popularCoins.find(item => item.id === coin));
  let coinOptions = $derived([
    ...instruments.filter(() => isCrypto).map(item => ({ value: `instrument:${item.id}`, label: `${item.name} · ${item.symbol} · ${chainById(item.chainId)?.name ?? item.provider ?? 'Verified'}`, instrument: item })),
    ...popularCoins.map(item => ({ value: item.id, label: `${item.name} · ${item.symbol}`, instrument: coinInstrument(item) })),
    { value: 'custom', label: 'Other token — enter details' }
  ]);
  /** The name follows a selected ticker or coin; it can still be changed under More options. */
  let nameInMore = $derived(automaticStock && !!selectedInstrument || isCrypto && coin !== 'custom');
  let inlineAvailability = $derived(typeValue === 'deposits' || typeValue === 'private' || startedLocked);
  let generalFee = $state<'feeAmount' | 'feePercent'>(started?.feeAmount !== undefined ? 'feeAmount' : 'feePercent');
  let hasFees = $derived(!!(draft[generalFee] || draft.profitFeePercent));
  let showsTerms = $derived(!cash || !!draft.entryPrice || hasFees);
  let moreOpen = $state(!!started && (started.direction === 'liability' || !!started.feeAmount || !!started.feePercent || !!started.profitFeePercent || !!started.note || !!started.withdrawalRestriction || !!started.priceReminder || !!started.entryPrice && !['equity', 'fund'].includes(started.assetType)));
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
  let stockPrice = $derived(automaticStock && selectedInstrument ? evaluatePosition({ ...draft, entryPrice: undefined, quantity: '1' }, data.instruments, data.quotes) : null);
  let valuationModes = $derived((['manual_price', 'manual_total', ...(selectedInstrument?.provider && selectedInstrument?.providerId ? ['market'] as const : [])] as const));
  const modeNames = { manual_price: 'Price per unit', manual_total: 'Total value', market: 'Market price', fx: 'Exchange rate' };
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

  function coinName(value: string) {
    return value.startsWith('instrument:') ? data.instruments.find(item => item.id === value.slice(11))?.name : popularCoins.find(item => item.id === value)?.name;
  }

  function selectCoin(value: string) {
    const previousName = coinName(coin);
    coin = value;
    if (value.startsWith('instrument:')) {
      const item = data.instruments.find(item => item.id === value.slice(11));
      draft.instrumentId = item?.id ?? null;
      draft.privateInstrument = undefined;
      if (item) { if (!draft.entryPrice) draft.currency = item.currency; draft.chainId = item.chainId; if (!draft.name || draft.name === previousName) draft.name = item.name; }
      return;
    }
    draft.instrumentId = null;
    if (draft.valuationMode === 'market') draft.valuationMode = 'manual_price';
    const known = popularCoins.find(item => item.id === value);
    if (known) {
      privateIdentity = 'provider'; symbol = known.symbol; providerId = known.id;
      if (!draft.name || draft.name === previousName) draft.name = known.name;
    } else if (value === 'custom') {
      if (popularCoins.some(item => item.id === providerId)) { symbol = ''; providerId = ''; }
      if (draft.name === previousName) draft.name = '';
    }
  }

  function setType(value: string) {
    const recordedTotal = draft.valuationMode === 'manual_total' ? draft.manualTotalValue : null;
    quoteRequest++; searchRequest++; clearTimeout(searchTimer);
    stockResults = []; stockError = ''; searching = false; loadingQuote = false;
    if (draft.name === coinName(coin)) draft.name = '';
    coin = '';
    draft.kind = value === 'deposits' ? 'bank_deposit' : value === 'defi' ? 'defi' : 'standard';
    draft.assetType = value === 'deposits' ? 'cash' : value === 'defi' ? 'crypto' : value as AssetType;
    draft.instrumentId = null;
    draft.privateInstrument = undefined;
    privateIdentity = ['equity', 'fund'].includes(value) ? 'equity' : value === 'crypto' ? 'provider' : 'generic';
    draft.chainId = null; draft.protocol = null; draft.pool = null; draft.breakdown = undefined;
    draft.valuationMode = draft.assetType === 'cash' ? 'fx' : value === 'equity' ? 'market' : draft.kind === 'defi' || value === 'private' ? 'manual_total' : 'manual_price';
    if (value === 'equity' && !position) draft.direction = 'asset';
    draft.manualUnitPrice = null; draft.manualTotalValue = value === 'private' ? recordedTotal : null;
  }

  untrack(() => { if (!initial.position && initial.type) setType(initial.type); });

  const initialObservation = untrack(() => observationFields);
  const initialIdentity = untrack(() => identityKey);
  let previousObservation = initialObservation;
  const initialFields = untrack(() => JSON.stringify([draft, checkedOn, unlock, availability, identityKey]));
  $effect(() => { dirty = JSON.stringify([draft, checkedOn, unlock, availability, identityKey]) !== initialFields; });
  $effect(() => {
    if (observationFields !== previousObservation) {
      previousObservation = observationFields;
      checkedOn = localDay();
    }
  });

  function fallbackName() {
    if (cash) return `${draft.currency.toUpperCase().trim()} ${draft.kind === 'bank_deposit' ? 'deposit' : 'cash'}`;
    return selectedInstrument?.name ?? knownCoin?.name ?? '';
  }

  function revealInvalid(event: Event) {
    englishValidation(event);
    const details = (event.target as HTMLElement).closest('details');
    if (details && !details.open) details.open = true;
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault(); error = '';
    if (automaticStock && loadingQuote) { error = 'Wait for the ticker price to load.'; return; }
    const unlockAt = availability === 'dated' && unlock ? unlock === initialUnlockDate && initial.position?.unlockAt ? initial.position.unlockAt : new Date(unlock + 'T00:00:00Z').toISOString() : null;
    const name = draft.name.trim() || fallbackName();
    // A manually valued stock records an exchange identity only when one is entered.
    const identity = stock && !automaticStock && !draft.instrumentId ? symbol.trim() || exchange.trim() ? 'equity' : 'generic' : privateIdentity;
    const next: Position = { ...draft, iconUrl: undefined, websiteUrl: cash ? null : draft.websiteUrl ?? null, name, currency: draft.currency.toUpperCase().trim(), locked: availability ? availability !== 'available' : undefined, unlockAt, quantity: draft.valuationMode === 'manual_total' && !draft.entryPrice ? null : draft.quantity, manualUnitPrice: draft.valuationMode === 'manual_price' ? draft.manualUnitPrice : null, manualTotalValue: draft.valuationMode === 'manual_total' ? draft.manualTotalValue : null, privateInstrument: !automaticStock && !draft.instrumentId && !cash && identity !== 'generic' ? newInstrument({ id: draft.privateInstrument?.id ?? crypto.randomUUID(), assetType: draft.assetType, name, symbol: symbol.trim(), currency: draft.currency.toUpperCase(), quoteUnitFactor, provider: identity === 'provider' ? 'coingecko' : null, providerId: identity === 'provider' ? providerId.trim() : null, exchange: identity === 'equity' ? exchange.trim().toUpperCase() : null, chainId: ['erc20', 'native'].includes(identity) ? draft.chainId : null, contractAddress: identity === 'erc20' ? contract.trim() : null, native: identity === 'native' }) : undefined };
    // An edit that leaves the value and its confirmation day alone keeps the original observation and freshness.
    Object.assign(next, checkDates(initial.position, {
      unchanged: !!initial.position && observationFields === initialObservation && checkedOn === localDay(initial.position.observedAt),
      pricingChanged: pricingChanged(next, initial.position, identityKey !== initialIdentity),
      checkedAt: checkedAt(checkedOn)
    }));
    const issues = validatePosition(next, data.instruments);
    if (issues.length) { error = issues.map((issue) => issue.message).join(' '); return; }
    try { await onsave(next); } catch (cause) { error = cause instanceof Error ? cause.message : 'The position could not be saved.'; }
  }
</script>

{#snippet currencySelect()}
  <SearchSelect label="Currency" bind:value={draft.currency} resetValue={automaticStock ? selectedInstrument?.currency ?? 'USD' : 'USD'} required options={currencies.filter(currency => !currency.withdrawnAt || currency.code === initial.position?.currency).map(currency => ({ value: currency.code, label: `${currency.code} · ${currency.name}`, currency: currency.code }))} />
{/snippet}
{#snippet nameField(optional: boolean)}
  <label>Asset name<input bind:value={draft.name} required={!optional} maxlength="160" placeholder={optional && !cash ? 'Optional' : cash ? draft.kind === 'bank_deposit' ? `Optional — e.g. 6-month ${draft.currency.toUpperCase()} deposit` : 'Optional — e.g. Checking account' : stock ? 'Company or holding name' : typeValue === 'private' ? 'Company, fund or deal name' : typeValue === 'defi' ? 'e.g. USDC lending' : 'Asset name'} /></label>
{/snippet}
{#snippet entryPriceField()}
  {@const unlisted = automaticStock && !selectedInstrument}
  <!-- Keep the original average at full precision until the owner edits it. -->
  <label>Entry price per unit<DecimalInput
    bind:value={() => draft.entryPrice && draft.entryPrice === started?.entryPrice ? detailDecimal(draft.entryPrice) : draft.entryPrice ?? '', value => draft.entryPrice = value || undefined}
    required={unlisted || hasFees} placeholder={unlisted ? '0.00' : 'Optional'} /><small>In {draft.currency}</small></label>
{/snippet}
{#snippet availabilityControl()}
  <fieldset class="segmented-field">
    <legend>Availability</legend>
    <div class="segmented" role="radiogroup" aria-label="Availability">
      {#if unspecified}<label><input type="radio" name="availability" value="" bind:group={availability} /><span>Unknown</span></label>{/if}
      {#each [['available', 'Available'], ['dated', 'Locked until a date'], ['unknown', 'Locked — date unknown']] as [value, label]}<label><input type="radio" name="availability" {value} bind:group={availability} /><span>{label}</span></label>{/each}
    </div>
  </fieldset>
  {#if availability === 'dated'}<label>{draft.kind === 'bank_deposit' ? 'Maturity date' : 'Unlock date'}<input type="date" bind:value={unlock} required /></label>{/if}
{/snippet}
{#snippet valuationControl()}
  <fieldset class="segmented-field">
    <legend class="sr-only">Valuation method</legend>
    <div class="segmented small" role="radiogroup" aria-label="Valuation method">
      {#each valuationModes as value}<label><input type="radio" name="valuation-mode" {value} bind:group={draft.valuationMode} /><span>{modeNames[value]}</span></label>{/each}
    </div>
  </fieldset>
{/snippet}

<form onsubmit={submit} oninvalidcapture={revealInvalid} oninput={englishValidation} class="form-stack asset-form">
  <div class="type-picker" role="radiogroup" aria-label="Asset type">
    {#each typeOptions as option}
      <label class="type-tile" class:selected={typeValue === option.value}>
        <input type="radio" name="asset-type" value={option.value} checked={typeValue === option.value} onchange={() => setType(option.value)} />
        <TypeIcon type={option.value} />
        <span>{option.label}</span>
      </label>
    {/each}
  </div>

  {#if cash}
    <div class="form-grid">
      <SearchSelect label="Account" bind:value={draft.accountId} required placeholder="Select an account" options={accountOptions} />
      {@render currencySelect()}
    </div>
    <label>Balance<DecimalInput bind:value={draft.quantity} required class="amount-input" /></label>
    {@render nameField(true)}
  {:else}
    <SearchSelect label="Account" bind:value={draft.accountId} required placeholder="Select an account" options={accountOptions} />
  {/if}

  {#if automaticStock}
    <SearchSelect label="Ticker or company" value={selectedInstrument?.providerId ?? selectedInstrument?.symbol ?? ''} options={stockOptions} onquery={searchStocks} onchange={selectStock} disabled={offline} placeholder="Search ticker or company, e.g. AAPL" />
    {#if searching || loadingQuote}<p class="muted field-status" role="status">{loadingQuote ? 'Loading the latest price…' : 'Searching…'}</p>{/if}
    {#if stockError}<p class="form-error" role="alert">{stockError}</p>{/if}
    {#if selectedInstrument}
      <div class="quote-card"><strong>Price: {stockPrice?.unitPrice != null ? formatMoney(new Decimal(stockPrice.unitPrice).times(stockPrice.quoteUnitFactor).toFixed(), draft.currency) : 'Unavailable'}</strong>{#if stockPrice?.stale}<span>Older than one day</span>{/if}{#if draft.entryPrice}<button type="button" class="text-link" onclick={() => selectStock('')}>Use entry price instead</button>{/if}</div>
    {:else}
      <p class="field-hint">Not listed yet? Enter a name and an entry price instead.</p>
      {@render nameField(false)}
    {/if}
    <div class="form-grid">
      <label>Shares<DecimalInput bind:value={draft.quantity} required placeholder="0" class="amount-input" /></label>
      {@render entryPriceField()}
    </div>
  {:else if isCrypto}
    <SearchSelect label="Coin" value={coin} sort={false} required placeholder="Search coin, e.g. Bitcoin" options={coinOptions} onchange={selectCoin} />
    {#if coin === 'custom'}
      {@render nameField(false)}
      <SearchSelect label="Instrument identity" bind:value={privateIdentity} options={[{ value: 'erc20', label: 'ERC-20 token — network & contract' }, { value: 'native', label: 'Native network asset' }, { value: 'provider', label: 'Crypto provider ID' }]} />
      <div class="form-grid">
        <label>Symbol<input bind:value={symbol} required maxlength="32" placeholder="ETH" /></label>
        {#if privateIdentity === 'erc20' || privateIdentity === 'native'}<label>Network / chain ID<input bind:value={draft.chainId} list="evm-networks" required pattern="[0-9]+" placeholder="1" /></label><datalist id="evm-networks">{#each chains as chain}<option value={chain.id}>{chain.name}</option>{/each}</datalist>{/if}
        {#if privateIdentity === 'provider'}<label>Exact CoinGecko ID<input bind:value={providerId} required placeholder="bitcoin" /></label>{/if}
      </div>
      {#if privateIdentity === 'erc20'}<label>Full contract address<input bind:value={contract} required pattern={'0x[a-fA-F0-9]{40}'} class="monospace" placeholder="0x…" spellcheck="false" /></label>{#if /^0x[\da-fA-F]{40}$/.test(contract)}<ContractAddress address={contract} chainId={draft.chainId} />{/if}{/if}
    {/if}
    {#if selectedInstrument && !data.quotes.some((quote) => quote.instrumentId === selectedInstrument?.id && quote.kind !== 'fx')}<p class="field-hint">No market quote is available for this instrument yet. Enter a manual price.</p>{/if}
    {#if valuationModes.length > 1}{@render valuationControl()}{/if}
    <div class="form-grid">
      {#if draft.valuationMode !== 'manual_total' || draft.entryPrice}<label>Quantity<DecimalInput bind:value={draft.quantity} required placeholder="0" class="amount-input" /></label>{/if}
      {#if draft.valuationMode === 'manual_price'}<label>Unit price ({draft.currency.toUpperCase()})<DecimalInput bind:value={draft.manualUnitPrice} required /></label>{/if}
      {#if draft.valuationMode === 'manual_total'}<label>Total value ({draft.currency.toUpperCase()})<DecimalInput bind:value={draft.manualTotalValue} required /></label>{/if}
    </div>
  {:else if !cash}
    {#if draft.kind === 'defi'}
      <div class="form-grid"><label>Protocol<input bind:value={draft.protocol} required placeholder="Aave" /></label><label>Network / chain ID<input bind:value={draft.chainId} list="evm-networks" placeholder="1" /></label></div>
      <datalist id="evm-networks">{#each chains as chain}<option value={chain.id}>{chain.name}</option>{/each}</datalist>
    {/if}
    {@render nameField(false)}
    {#if stock}<p class="field-hint">Valued manually. <button type="button" class="text-link" onclick={() => { draft.valuationMode = 'market'; draft.instrumentId = null; }}>Choose a ticker for automatic prices</button></p>{/if}
    {#if instruments.length && draft.kind !== 'defi' && typeValue !== 'private'}
      <SearchSelect label="Instrument" value={draft.instrumentId ?? ''} onchange={(value) => { draft.instrumentId = value || null; if (!draft.instrumentId) { if (draft.valuationMode === 'market') draft.valuationMode = 'manual_price'; privateIdentity = ['equity', 'fund'].includes(draft.assetType) ? 'equity' : 'generic'; } const item = data.instruments.find((i) => i.id === draft.instrumentId); if (item) { if (!draft.entryPrice) draft.currency = item.currency; draft.chainId = item.chainId; if (!draft.name) draft.name = item.name; } }} options={[{ value: '', label: 'Private manually valued asset' }, ...instruments.map((item) => ({ value: item.id, label: `${item.name} · ${item.symbol} · ${item.exchange ?? item.chainId ?? item.provider ?? 'Recorded metadata'} · ${item.currency}` }))]} />
    {/if}
    {#if stock && !draft.instrumentId}
      <div class="form-grid"><label>Symbol<input bind:value={symbol} required={!draft.entryPrice} maxlength="32" placeholder="AAPL" /></label><label>Exchange / MIC<input bind:value={exchange} required={!draft.entryPrice} maxlength="20" placeholder="XNAS" list="exchanges" /></label></div>
      <datalist id="exchanges"><option value="XNAS">Nasdaq</option><option value="XNYS">NYSE</option><option value="XHKG">Hong Kong</option><option value="XSHG">Shanghai / STAR</option><option value="XSHE">Shenzhen</option></datalist>
    {/if}
    {#if draft.kind !== 'defi'}{@render valuationControl()}{/if}
    <div class="form-grid">
      {#if draft.valuationMode !== 'manual_total' || draft.entryPrice}<label>Quantity<DecimalInput bind:value={draft.quantity} required placeholder="0" class="amount-input" /></label>{/if}
      {#if draft.valuationMode === 'manual_price'}<label>Unit price ({draft.currency.toUpperCase()})<DecimalInput bind:value={draft.manualUnitPrice} required /></label>{/if}
      {#if draft.valuationMode === 'manual_total'}<label>Total value ({draft.currency.toUpperCase()})<DecimalInput bind:value={draft.manualTotalValue} required allowNegative={draft.kind === 'defi' && draft.direction === 'asset'} class="amount-input" /></label>{/if}
      {@render currencySelect()}
    </div>
    {#if draft.kind === 'defi'}
      <details class="form-details"><summary>Optional USD breakdown</summary><div class="form-stack">{#each breakdownFields as field}<label>{field.label} (USD)<DecimalInput bind:value={() => draft.breakdown?.[field.key] ?? '', value => { draft.breakdown ??= { supplyUsd: null, debtUsd: null, rewardsUsd: null }; draft.breakdown[field.key] = value || null; }} placeholder="Not provided" /></label>{/each}</div></details>
    {/if}
  {/if}

  <JurisdictionField bind:value={draft.jurisdiction} fallback={jurisdictionKey(undefined, data.accounts.find(account => account.id === draft.accountId))} from="account" />
  {#if inlineAvailability}{@render availabilityControl()}{/if}

  <details class="form-details more-options" bind:open={moreOpen}>
    <summary>More options</summary>
    <div class="form-stack">
      {#if nameInMore}{@render nameField(true)}{/if}
      {#if automaticStock || isCrypto}{@render currencySelect()}{/if}
      {#if !automaticStock || draft.direction === 'liability'}<label class="check-label"><input type="checkbox" checked={draft.direction === 'liability'} onchange={(event) => draft.direction = event.currentTarget.checked ? 'liability' : 'asset'} />This is a debt or liability<small>Enter the amount owed as a positive number.</small></label>{/if}
      {#if showsTerms && (draft.direction === 'asset' || draft.entryPrice || hasFees)}
        <fieldset class="terms-group">
          <legend>{automaticStock ? 'Exit commissions' : 'Entry price & exit commissions'}</legend>
          {#if !automaticStock}
            <div class="form-grid">
              {@render entryPriceField()}
              {#if draft.valuationMode === 'manual_total' && draft.entryPrice && !isCrypto}<label>Units held<DecimalInput bind:value={draft.quantity} required placeholder="0" /></label>{/if}
            </div>
          {/if}
          <div class="form-grid">
            <div class="fee-field">
              <label>
                <span>General commission{' '}<span class="sr-only">({generalFee === 'feeAmount' ? draft.currency : '%'})</span></span>
                <DecimalInput bind:value={() => draft[generalFee] ?? '', value => draft[generalFee] = value || undefined} placeholder="None" />
              </label>
              <select aria-label="General commission unit" bind:value={() => generalFee, (unit: typeof generalFee) => {
                delete draft[generalFee];
                generalFee = unit;
              }}>
                <option value="feePercent">%</option>
                <option value="feeAmount">{draft.currency}</option>
              </select>
              <small>{generalFee === 'feeAmount' ? 'Fixed amount deducted before profit commission.' : 'Of the invested amount, at exit.'}</small>
            </div>
            <label>Profit commission (%)<DecimalInput bind:value={() => draft.profitFeePercent ?? '', value => draft.profitFeePercent = value || undefined} placeholder="None" /><small>{generalFee === 'feeAmount' ? 'Of positive gains after the fixed fee.' : 'Of positive gains, before the general fee.'}</small></label>
          </div>
        </fieldset>
      {/if}
      {#if draft.kind === 'defi'}<label>Pool or strategy<input bind:value={draft.pool} placeholder="Optional" /></label>{/if}
      {#if stock && !draft.instrumentId && !automaticStock && (symbol || exchange)}<label>Quote unit factor<DecimalInput bind:value={quoteUnitFactor} required placeholder="1" /><small>1 for major currency units; 0.01 for cents.</small></label>{/if}
      {#if !inlineAvailability}{@render availabilityControl()}{/if}
      {#if !automaticStock}<label>Checked on<input type="date" bind:value={checkedOn} max={localDay()} required /></label>{/if}
      {#if showsPriceReminder}
        <label>Price reminder
          <select bind:value={() => draft.priceReminder ?? '', (value: PriceReminder | '') => draft.priceReminder = value || undefined}>
            <option value="">Default · every {confirmationDays(draft.assetType)} days</option>
            {#each PRICE_REMINDERS as reminder}
              <option value={reminder}>{reminder === 'never' ? 'Never' : `Every ${confirmationDays(draft.assetType, reminder)} days`}</option>
            {/each}
          </select>
          <small>When to ask you to confirm the value you entered.</small>
        </label>
      {/if}
      {#if !cash}<WebsiteIconField bind:value={draft.websiteUrl} label={draft.name || fallbackName()} instrument={draft.privateInstrument ?? selectedInstrument ?? (knownCoin ? coinInstrument(knownCoin) : undefined)} />{/if}
      <label>Note<textarea bind:value={draft.note} rows="2" maxlength="4000" placeholder="Optional"></textarea></label>
      <label>Withdrawal restrictions<input bind:value={draft.withdrawalRestriction} maxlength="1000" placeholder="Optional" /></label>
    </div>
  </details>

  {#if offline}<p class="notice warning" role="status">You’re offline. Reconnect before saving.</p>{/if}
  {#if error}<p class="form-error" role="alert">{error}</p>{/if}
  <div class="form-actions"><button type="button" class="button secondary" onclick={oncancel}>Cancel</button><button class="button primary" disabled={busy || offline || loadingQuote || (automaticStock && !draft.instrumentId && !draft.entryPrice)}>{busy ? 'Saving…' : position ? 'Save changes' : 'Add asset'}</button></div>
</form>

<style>
  .asset-form { gap: 16px; }
  .type-picker { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 6px; }
  .type-tile { position: relative; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 5px; min-height: 66px; padding: 8px 4px; border: 1px solid var(--control-line); border-radius: 10px; background: var(--surface); color: var(--label); font-size: 12px; font-weight: 550; text-align: center; line-height: 1.25; cursor: pointer; transition: border-color .15s, background .15s, color .15s; }
  .type-tile:hover { border-color: var(--control-line-hover); color: var(--ink); }
  .type-tile.selected { border-color: var(--accent); background: var(--accent-wash); color: var(--accent-dark); box-shadow: inset 0 0 0 1px var(--accent); }
  .type-tile :global(.type-icon) { width: 22px; height: 22px; }
  .type-tile input { position: absolute; opacity: 0; inset: 0; margin: 0; width: 100%; height: 100%; min-height: 0; cursor: pointer; }
  .type-tile:has(input:focus-visible) { outline: 3px solid var(--focus); outline-offset: 2px; }
  :global(.amount-input) { font-size: 16px; font-weight: 550; font-variant-numeric: tabular-nums; }
  .field-hint { font-size: 12px; color: var(--muted); line-height: 1.55; margin-top: -6px; }
  .field-hint .text-link { min-height: 0; display: inline; }
  .field-status { font-size: 12px; margin-top: -6px; }
  .quote-card { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; padding: 11px 14px; border-radius: 9px; background: var(--accent-wash); border: 1px solid var(--accent-line); }
  .quote-card strong { font-size: 14px; color: var(--accent-dark); }
  .quote-card span { font-size: 12px; color: var(--muted); }
  .quote-card .text-link { margin-left: auto; min-height: 0; }
  .more-options > summary { font-size: 13px; color: var(--label); }
  .fee-field { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 7px; align-content: start; align-items: end; }
  .fee-field select { width: auto; padding-inline: 9px; }
  .fee-field small { grid-column: 1 / -1; color: var(--muted); }
  .terms-group { border: 0; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 12px; min-width: 0; }
  .terms-group legend { font-size: 12px; font-weight: 650; letter-spacing: .4px; text-transform: uppercase; color: var(--muted); padding: 0; margin-bottom: 10px; }
  .check-label small { display: block; width: 100%; color: var(--muted); }
  .check-label:has(small) { flex-wrap: wrap; row-gap: 0; }
  @media (max-width: 680px) {
    .type-picker { grid-template-columns: repeat(4, minmax(0, 1fr)); }
    .type-tile { min-height: 60px; font-size: 11px; }
  }
</style>
