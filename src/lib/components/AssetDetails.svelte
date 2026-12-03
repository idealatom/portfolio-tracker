<script lang="ts">
  import BridgeSettlementReview from './BridgeSettlementReview.svelte';
  import WalletReconciliation from './WalletReconciliation.svelte';
  import { portfolio } from '#lib/client/portfolio.svelte.ts';
  import { hint } from './hint';
  import type { Account, PortfolioData, PortfolioValuation, Position, Snapshot } from '#lib/domain/types.ts';
  import { Decimal, evaluatePosition, quoteIndex } from '#lib/domain/index.ts';
  import type { AccountRow } from './account-rows';
  import ActionIcon from './ActionIcon.svelte';
  import ContractAddress from './ContractAddress.svelte';
  import Modal from './Modal.svelte';
  import AccountName from './AccountName.svelte';
  import ExactNumber from './ExactNumber.svelte';
  import RollingNumber from './RollingNumber.svelte';
  import { chainById } from '#lib/catalog.ts';
  import PositionAvailability from './PositionAvailability.svelte';
  import HoldingHistory from './HoldingHistory.svelte';
  import { evmHistoryNetwork, isBitcoinHistoryInstrument, type HoldingHistoryPoint } from '#lib/domain/holding-history.ts';
  import HistoryChart from './HistoryChart.svelte';
  import { pricedChainIntervals, type PositionHistory, dateTime, formatMoney, formatQuantity, modeLabels, estimateMoney, relativeTime, reviewAction, shortPrice, shortQuantity, staleSubject } from './display';
  let { position, data, valuation, busy, onedit, onconfirm, onclose, onrange, onaccount, accountRow, onrefresh, onsync }: {
    position: Position;
    data: PortfolioData;
    valuation: PortfolioValuation;
    busy: boolean;
    onedit: () => void;
    accountRow?: AccountRow;
    onrefresh: () => void;
    onsync: (account: Account) => void;
    onconfirm: () => Promise<void>;
    onclose: () => Promise<void>;
    onrange: (from: string, to: string, details: boolean) => Promise<Snapshot[]>;
    /** Opens the account this position belongs to. */
    onaccount?: (account: Account) => void;
  } = $props();
  let item = $derived(valuation.items.find((item) => item.positionId === position.id));
  let investment = $derived(position.entryPrice !== undefined ? evaluatePosition(position, data.instruments, data.quotes).investment : undefined);
  let instrument = $derived(position.privateInstrument ?? data.instruments.find((item) => item.id === position.instrumentId));
  let account = $derived(data.accounts.find((account) => account.id === position.accountId));
  let chain = $derived(chainById(instrument?.chainId ?? position.chainId ?? ''));
  let quote = $derived(position.valuationMode === 'market' && position.instrumentId ? quoteIndex(data.quotes).market(position.instrumentId) : undefined);
  let staleAbout = $derived(item?.stale ? staleSubject(item, position) : null);
  let action = $derived(item && account ? reviewAction(item, position, account, instrument) : null);
  let missingFx = $derived(item?.valueUsd === null && (item.priceKind === 'fx' || item.priceKind === 'manual') && item.fxRate === null);
  let sourceLabel = $derived(position.source === 'binance' ? `Binance · ${position.pool}` : position.source === 'bitcoin' ? `Amount: Bitcoin sync · Price: ${quote?.source ?? 'awaiting market quote'}` : position.source === 'debank'
    ? item?.source === 'market' ? `Amount: DeBank sync · Price: ${quote?.source ?? 'market quote'}` : 'DeBank sync · value at the last sync'
    : position.source === 'romanson' ? quote ? `Romanson sync · Price: ${quote.source}` : 'Romanson sync'
    : item?.priceKind === 'fx' ? `Balance in ${position.currency}`
    : item?.priceKind === 'missing' ? 'Market quote unavailable'
    : item?.source === 'market' ? `Market quote · ${item.priceKind}` : 'Manual entry');
  let profitFeePercent = $derived(Number(position.profitFeePercent ?? 0));
  let feePercent = $derived(Number(position.feePercent ?? 0));
  let valueLabel = $derived(position.direction === 'liability' ? 'Liability' : feePercent || profitFeePercent ? 'Value after exit commissions' : 'Current value');
  let modeLabel = $derived(position.source === 'debank'
    ? item?.source === 'market' ? `Market price · ${quote?.source ?? 'market quote'}` : position.valuationMode === 'market' ? 'DeBank value · no market price yet' : 'DeBank value at the last sync'
    : position.valuationMode === 'market' && investment && item?.source === 'manual' ? 'Entry price · not yet quoted'
    : position.source === 'romanson' && position.valuationMode !== 'market' ? position.valuationMode === 'manual_price' ? 'Romanson price' : 'Romanson allocation'
    : modeLabels[position.valuationMode]);
  let quantity = $derived(position.closed ? '0' : position.quantity);
  let unitPrice = $derived(item?.unitPrice ? new Decimal(item.unitPrice).times(item.quoteUnitFactor ?? '1').toFixed() : null);
  let quantityUnit = $derived(position.assetType === 'cash' ? position.currency : position.assetType === 'crypto' ? instrument?.symbol : undefined);
  let roi = $derived(investment?.roiPercent == null ? null : new Decimal(investment.roiPercent).toDecimalPlaces(2));
  let profit = $derived(investment?.profit == null ? null : new Decimal(investment.profit));
  let hasCards = $derived(!!investment || position.kind === 'defi' || !!instrument?.contractAddress || !!instrument?.native || !!position.note);
  let error = $state('');
  let closing = $state(false);
  let holdingPoints = $state<HoldingHistoryPoint[]>([]);
  let period = $state('30D');
  let marketHistory = $state.raw<PositionHistory | null>(null);
  let needsPrices = $derived(instrument?.currency === 'USD' && (isBitcoinHistoryInstrument(instrument) && position.source === 'bitcoin' || instrument.native && evmHistoryNetwork(instrument.chainId)) && holdingPoints.some((p, index) => p.source !== 'manual' && holdingPoints[index + 1]?.source === p.source));
  let priceSamples = $derived(marketHistory ? pricedChainIntervals(holdingPoints, marketHistory, position, instrument) : []);
  $effect(() => {
    if (!needsPrices) return;
    let active = true;
    // The normal price backfill runs over the last month. Older dated balances keep their own observed prices.
    portfolio.loadPositionHistory(32).then(history => { if (active) marketHistory = history; }).catch(() => {});
    return () => { active = false; };
  });
  async function run(action: () => Promise<void>) { error = ''; try { await action(); } catch (cause) { error = cause instanceof Error ? cause.message : 'The action could not be completed.'; } }
  /** Prices and FX rates converted between currencies carry dozens of meaningless digits; 15 significant digits is exact enough. */
  const money = (value: string | null) => formatMoney(value, position.currency);
  const deduction = (value: string | null) => value === null ? money(null) : `−${money(value)}`;
</script>

<div class="asset-hero">
  <HistoryChart {holdingPoints} {priceSamples} bind:period title={valueLabel} current={{ valueUsd: position.closed ? '0' : item?.valueUsd ?? null, precision: item?.precision, roundingErrorUsd: item?.roundingErrorUsd }} snapshots={data.snapshots} settings={data.settings} positionId={position.id} historyStartedAt={data.settings.observationStartedAt} {onrange}>
    {#snippet footer()}
      <dl class="kpi-strip asset-facts">
        {#if account}
          <div><dt>Account</dt><dd>{#if onaccount}<button type="button" class="account-link" aria-label={`Open account ${account.name}`} {@attach hint('Open account')} onclick={() => onaccount(account!)}><AccountName {account} /><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg></button>{:else}<AccountName {account} />{/if}</dd></div>
        {/if}
        {#if quantity !== null}<div><dt>{position.source === 'romanson' ? 'Estimated shares' : 'Confirmed amount'}</dt><dd><ExactNumber text={shortQuantity(quantity)} exact={new Decimal(quantity).toFixed()} />{#if quantityUnit}{' '}<small>{quantityUnit}</small>{/if}</dd></div>{/if}
        {#if position.valuationMode === 'fx'}
          {#if position.currency !== 'USD'}<div><dt>USD per {position.currency}</dt><dd>{#if item?.fxRate}<ExactNumber text={shortQuantity(item.fxRate)} exact={item.fxRate} />{:else}Not available{/if}</dd></div>{/if}
        {:else if unitPrice || position.valuationMode !== 'manual_total'}
          <div><dt>Unit price</dt><dd>{#if unitPrice}<ExactNumber text={shortPrice(unitPrice, position.currency)} exact={unitPrice} />{:else}Not available{/if} <small class="fact-note">{modeLabel}</small></dd></div>
        {:else}
          <div><dt>Valuation</dt><dd>{modeLabel}</dd></div>
        {/if}
        <div><dt>Availability</dt><dd><PositionAvailability {position} settings={data.settings} /></dd></div>
        <div><dt>Balance confirmed</dt><dd>{dateTime(position.observedAt, data.settings)}</dd></div>
        {#if position.withdrawalRestriction}<div class="wide"><dt>Withdrawal restrictions</dt><dd>{position.withdrawalRestriction}</dd></div>{/if}
      </dl>
    {/snippet}
  </HistoryChart>
</div>

<WalletReconciliation {data} {valuation} accountId={position.accountId} positionId={position.id} {onaccount} />
{#key position.id}<BridgeSettlementReview {position} {account} {instrument} {data} />{/key}
{#if position.closed}<p class="notice">Closed position.</p>{/if}
{#if account?.archived}<p class="notice">Account archived · not counted in the total.</p>{:else if !position.closed && item && !item.includedInTotal}<p class="notice">Part of the account total · not counted again.</p>{/if}
{#if !position.closed && item && (item.valueUsd === null || staleAbout)}
  <div class="notice warning">
    {#if item.valueUsd === null}
      <strong>Valuation unavailable</strong>
      {#if missingFx}<p>No exchange rate from {position.currency} to USD is available.</p>
      {:else if item.priceKind === 'missing'}<p>No market price is available for this position.</p>{/if}
    {:else if staleAbout === 'value'}
      <strong>Is this value still right?</strong>
      <p>Last confirmed {relativeTime(item.priceObservedAt ?? position.observedAt)} ({dateTime(item.priceObservedAt ?? position.observedAt, data.settings)}).</p>
    {:else if staleAbout === 'amount' && (position.source === 'bitcoin' || position.source === 'binance' || position.source === 'romanson')}
      <strong>{position.source === 'bitcoin' ? 'Bitcoin' : position.source === 'binance' ? 'Binance' : 'Romanson'} balance is out of date</strong>
      <p>Last synced {dateTime(position.observedAt, data.settings)}.</p>
    {:else if staleAbout === 'amount'}
      <strong>{position.stale ? 'Not in the latest DeBank sync' : 'DeBank data is out of date'}</strong>
      <p>Last balance observation: {dateTime(item.observedAt, data.settings)}.</p>
    {:else if staleAbout === 'fx'}
      <strong>Exchange rate is out of date</strong>
      <p>Last exchange rate: {dateTime(item.fxObservedAt, data.settings)}.</p>
    {:else}
      <strong>Price is out of date</strong>
      {#if item.priceObservedAt}<p>Latest price from {dateTime(item.priceObservedAt, data.settings)}.</p>{/if}
    {/if}
    {#if action === 'quotes'}
      <button class="button secondary small" disabled={busy} onclick={onrefresh}><ActionIcon name="sync" />Refresh prices &amp; rates</button>
    {:else if action === 'sync' && account && accountRow}
      <button class="button secondary small" disabled={busy || accountRow.withoutSlot} onclick={() => onsync(account!)}><ActionIcon name="sync" />Sync {accountRow.provider}</button>
      {#if accountRow.withoutSlot}<p>{accountRow.status.hint}</p>{/if}
    {:else if action === 'confirm'}
      <button class="button secondary small" disabled={busy} onclick={() => run(onconfirm)}><ActionIcon name="confirm" />Confirm unchanged</button>
    {/if}
  </div>
{/if}

{#key position.id}
  <HoldingHistory {position} {account} {instrument} {busy} bind:points={holdingPoints} onshowall={() => period = 'ALL'} />
{/key}

{#if hasCards}<div class="asset-sections">
  {#if investment && position.entryPrice !== undefined}
    <section class="asset-card" aria-labelledby="investment-heading">
      <h3 id="investment-heading">Investment</h3>
      <dl class="ledger">
        <div><dt>{profitFeePercent || feePercent ? 'Value before commissions' : 'Current value'}</dt><dd><RollingNumber text={money(investment.grossValue)} value={investment.grossValue} /></dd></div>
        {#if profitFeePercent}<div><dt>Profit commission <small>{formatQuantity(position.profitFeePercent!)}% of gain</small></dt><dd>{deduction(investment.profitFee)}</dd></div>{/if}
        {#if feePercent}<div><dt>General commission <small>{formatQuantity(position.feePercent!)}% of invested</small></dt><dd>{deduction(investment.fee)}</dd></div>{/if}
        {#if profitFeePercent || feePercent}<div class="subtotal"><dt>Net proceeds</dt><dd><RollingNumber text={money(investment.netValue)} value={investment.netValue} /></dd></div>{/if}
        <div><dt>Invested {#if quantity !== null}<small><ExactNumber text={shortQuantity(quantity)} exact={new Decimal(quantity).toFixed()} /> × <ExactNumber text={shortPrice(position.entryPrice, position.currency)} exact={new Decimal(position.entryPrice).toFixed()} /> entry price</small>{:else}<small>{shortPrice(position.entryPrice, position.currency)} entry price</small>{/if}</dt><dd>{deduction(investment.invested)}</dd></div>
        <div class="total"><dt>Net profit / loss</dt><dd class:positive={profit?.gt(0)} class:negative={profit?.lt(0)}><span><RollingNumber text={`${profit?.gt(0) ? '+' : ''}${money(investment.profit)}`} value={investment.profit} /></span>{#if roi !== null}<span class="roi" {@attach hint('Net profit divided by invested capital, after exit commissions')}>{roi.gt(0) ? '+' : ''}{formatQuantity(roi.toFixed())}%</span>{/if}</dd></div>
      </dl>
    </section>
  {/if}
  {#if position.kind === 'defi'}
    <section class="asset-card">
      <h3>{position.protocol ?? 'DeFi position'}</h3>
      <p class="card-lead">{chain?.name ?? position.chainId ?? 'Network not specified'}{position.pool ? ` · ${position.pool}` : ''}</p>
      {#if position.breakdown}
        <dl class="ledger">
          <div><dt>Supply</dt><dd><RollingNumber text={estimateMoney(position.breakdown.supplyUsd, item)} value={position.breakdown.supplyUsd} /></dd></div>
          <div><dt>Debt</dt><dd><RollingNumber text={estimateMoney(position.breakdown.debtUsd, item)} value={position.breakdown.debtUsd} /></dd></div>
          <div><dt>Rewards</dt><dd><RollingNumber text={estimateMoney(position.breakdown.rewardsUsd, item)} value={position.breakdown.rewardsUsd} /></dd></div>
        </dl>
      {/if}
    </section>
  {/if}
  {#if instrument?.contractAddress}
    <section class="asset-card">
      <h3>Token identity</h3>
      <dl class="stacked">
        <div><dt>Network</dt><dd>{chain?.name ?? instrument.chainId}</dd></div>
        <div><dt>Contract address</dt><dd><ContractAddress address={instrument.contractAddress} chainId={instrument.chainId ?? position.chainId} /></dd></div>
      </dl>
    </section>
  {:else if instrument?.native}
    <section class="asset-card">
      <h3>Token identity</h3>
      <p class="card-lead">Native asset · {chain?.name ?? instrument.chainId}</p>
    </section>
  {/if}
  {#if position.note}<section class="asset-card"><h3>Note</h3><p class="user-note">{position.note}</p></section>{/if}
</div>{/if}
<details class="asset-card valuation-details">
  <summary>Valuation details</summary>
  <dl class="ledger">
    <div><dt>Source</dt><dd>{sourceLabel}</dd></div>
    {#if item?.priceKind === 'fx'}
      {#if position.currency !== 'USD'}<div><dt>Exchange rate observed</dt><dd>{dateTime(item.fxObservedAt, data.settings)}</dd></div>{/if}
    {:else}
      <div><dt>{position.valuationMode === 'manual_total' ? 'Value observed' : 'Price observed'}</dt><dd>{dateTime(item?.priceObservedAt, data.settings)}</dd></div>
    {/if}
    {#if position.valuationMode !== 'fx' && (position.currency !== 'USD' || item?.fxRate !== '1')}<div><dt>Applied FX · USD per {position.currency}</dt><dd>{#if item?.fxRate}<ExactNumber text={shortQuantity(item.fxRate)} exact={item.fxRate} />{:else}Not available{/if}</dd></div>{/if}
    {#if instrument?.exchange}<div><dt>Exchange</dt><dd>{instrument.exchange}</dd></div>{/if}
    {#if instrument?.isin}<div><dt>ISIN</dt><dd>{instrument.isin}</dd></div>{/if}
    {#if instrument?.providerId}<div><dt>Verified provider ID</dt><dd>{instrument.provider} / {instrument.providerId}</dd></div>{/if}
  </dl>
</details>

{#if error}<p class="form-error" role="alert">{error}</p>{/if}
{#if closing}
  <Modal title="Close this position?" onclose={() => closing = false}>
    {#snippet children(close)}
      <p style:margin-top="0">Its current quantity and value become zero. Saved history stays available.</p>
      <div class="form-actions"><button class="button secondary" onclick={close}>Keep position</button><button class="button danger" disabled={busy} onclick={async () => { await run(onclose); closing = false; }}>Confirm close</button></div>
    {/snippet}
  </Modal>
{/if}
{#if !position.closed && position.source === 'manual'}<div class="form-actions split"><button class="button danger-text" disabled={busy} onclick={() => closing = true}><ActionIcon name="close" />Close position</button><div class="inline-actions">{#if !(staleAbout && action === 'confirm')}<button class="button secondary" disabled={busy} onclick={() => run(onconfirm)}><ActionIcon name="confirm" />Confirm unchanged</button>{/if}<button class="button primary" onclick={onedit}><ActionIcon name="edit" />Edit position</button></div></div>{/if}

<style>
  .asset-hero :global(.chart-panel) { margin: 0 0 14px; }
  .asset-facts { gap: 12px 32px; }
  .asset-facts dd { font-size: 14px; }
  .asset-facts dd small { font-weight: 400; }
  .fact-note::before { content: '· '; }
  .asset-facts .wide { flex-basis: 100%; }
  .asset-facts .wide dd { font-weight: 400; font-size: 13px; }
  .account-link { display: inline-flex; align-items: center; gap: 2px; max-width: 100%; min-height: 24px; padding: 0; border: 0; background: transparent; color: var(--accent); font: inherit; font-weight: 600; text-align: left; cursor: pointer; }
  .account-link:hover { color: var(--accent-dark); }
  .account-link:hover :global(.account-name > span:last-child) { text-decoration: underline; text-underline-offset: 3px; }
  .account-link svg { width: 16px; height: 16px; flex: 0 0 16px; }
  /* At most two columns in the wide dialog; a lone card takes the full width. */
  .asset-sections { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 340px), 1fr)); gap: 14px; margin-bottom: 14px; }
  .asset-card { min-width: 0; padding: 16px 18px; border: 1px solid var(--line); border-radius: var(--radius); }
  .asset-card h3 { font-size: 13px; font-weight: 650; margin-bottom: 10px; }
  .asset-card p { font-size: 13px; line-height: 1.6; }
  .card-lead { color: var(--muted); margin-bottom: 8px; }
  .ledger > div { display: flex; justify-content: space-between; align-items: baseline; gap: 16px; padding: 6px 0; }
  .ledger > div + div { border-top: 1px dashed var(--line); }
  .ledger dt { margin: 0; color: var(--ink); font-size: 13px; }
  .ledger dt small { display: block; color: var(--muted); font-size: 11px; }
  .ledger dd { flex-shrink: 0; max-width: 60%; font-size: 13px; text-align: right; overflow-wrap: anywhere; }
  .ledger > .subtotal, .ledger > .total { border-top: 1px solid var(--ink); }
  .ledger > .subtotal dt, .ledger > .subtotal dd, .ledger > .total dt { font-weight: 600; }
  .ledger > .total { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.5fr); }
  .ledger > .total dd { display: inline-flex; min-width: 0; max-width: 100%; flex-wrap: wrap; justify-content: flex-end; align-items: baseline; gap: 4px 8px; font-size: 15px; font-weight: 650; }
  .ledger .positive { color: var(--accent); }
  .roi { padding: 1px 7px; border-radius: 999px; background: color-mix(in srgb, currentColor 12%, transparent); font-size: 11px; font-weight: 600; }
  .stacked > div + div { margin-top: 10px; }
  .stacked dt { margin-bottom: 2px; }
  .valuation-details { display: block; padding-block: 0; }
  .valuation-details[open] { padding-bottom: 10px; }
  .valuation-details .ledger dt { color: var(--muted); }
  @media (max-width: 680px) {
    /* Keep all eight history periods on one row in the narrow dialog. */
    .asset-hero :global(.periods button) { min-width: 0; padding-inline: 2px; }
    .asset-card { padding: 14px; }
    .asset-facts dd { font-size: 13px; }
    .fact-note { display: block; }
    .fact-note::before { content: none; }
    .asset-facts .wide { grid-column: 1 / -1; }
  }
</style>
