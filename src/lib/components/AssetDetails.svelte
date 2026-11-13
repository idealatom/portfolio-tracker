<script lang="ts">
  import type { Account, PortfolioData, PortfolioValuation, Position, Snapshot } from '#lib/domain/types.ts';
  import { confirmationDays, Decimal, evaluatePosition, formatMoney, formatQuantity } from '#lib/domain/index.ts';
  import ContractAddress from './ContractAddress.svelte';
  import AccountName from './AccountName.svelte';
  import ExactNumber from './ExactNumber.svelte';
  import { chainById } from '#lib/catalog.ts';
  import PositionAvailability from './PositionAvailability.svelte';
  import HistoryChart from './HistoryChart.svelte';
  import { dateTime, modeLabels, estimateMoney, relativeTime, shortPrice, shortQuantity } from './display';
  let { position, data, valuation, busy, onedit, onconfirm, onclose, onrange, onaccount }: {
    position: Position;
    data: PortfolioData;
    valuation: PortfolioValuation;
    busy: boolean;
    onedit: () => void;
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
  let quote = $derived(position.valuationMode === 'market' && position.instrumentId ? data.quotes.filter(row => row.instrumentId === position.instrumentId && row.kind !== 'fx').sort((a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt))[0] : undefined);
  /** A wallet holding priced by the market whose price is current: when it is stale, the last DeBank sync is what aged. */
  let walletAmountStale = $derived(position.source === 'debank' && item?.source === 'market' && !!quote && !quote.stale && Date.now() - Date.parse(quote.observedAt) < 86_400_000);
  let sourceLabel = $derived(position.source === 'debank'
    ? item?.source === 'market' ? `Amount: DeBank sync · Price: ${quote?.source ?? 'market quote'}` : 'DeBank sync · value at the last sync'
    : item?.source === 'market' ? `Market quote · ${item.priceKind}` : item?.priceKind === 'missing' ? 'Manual · price missing' : 'Manual entry');
  let profitFeePercent = $derived(Number(position.profitFeePercent ?? 0));
  let feePercent = $derived(Number(position.feePercent ?? 0));
  let valueLabel = $derived(position.direction === 'liability' ? 'Liability' : feePercent || profitFeePercent ? 'Value after exit commissions' : 'Current value');
  let modeLabel = $derived(position.source === 'debank'
    ? item?.source === 'market' ? `Market price · ${quote?.source ?? 'market quote'}` : position.valuationMode === 'market' ? 'DeBank value · no market price yet' : 'DeBank value at the last sync'
    : position.valuationMode === 'market' && investment && item?.source === 'manual' ? 'Entry price · not yet quoted' : modeLabels[position.valuationMode]);
  let quantity = $derived(position.closed ? '0' : position.quantity);
  let unitPrice = $derived(item?.unitPrice ? new Decimal(item.unitPrice).times(item.quoteUnitFactor ?? '1').toFixed() : null);
  let quantityUnit = $derived(position.assetType === 'cash' ? position.currency : position.assetType === 'crypto' ? instrument?.symbol : undefined);
  let roi = $derived(investment?.roiPercent == null ? null : new Decimal(investment.roiPercent).toDecimalPlaces(2));
  let profit = $derived(investment?.profit == null ? null : new Decimal(investment.profit));
  let hasCards = $derived(!!investment || position.kind === 'defi' || !!instrument?.contractAddress || !!instrument?.native || !!position.note);
  let error = $state('');
  let closing = $state(false);
  async function run(action: () => Promise<void>) { error = ''; try { await action(); } catch (cause) { error = cause instanceof Error ? cause.message : 'The action could not be completed.'; } }
  /** Prices and FX rates converted between currencies carry dozens of meaningless digits; 15 significant digits is exact enough. */
  const exact = (value: string) => new Decimal(value).toSignificantDigits(15).toFixed();
  const money = (value: string | null) => formatMoney(value, position.currency);
  const deduction = (value: string | null) => value === null ? money(null) : `−${money(value)}`;
</script>

<div class="asset-hero">
  <HistoryChart title={valueLabel} current={{ valueUsd: position.closed ? '0' : item?.valueUsd ?? null, precision: item?.precision, roundingErrorUsd: item?.roundingErrorUsd }} snapshots={data.snapshots} settings={data.settings} positionId={position.id} historyStartedAt={data.settings.observationStartedAt} {onrange}>
    {#snippet footer()}
      <dl class="kpi-strip asset-facts">
        {#if account}
          <div><dt>Account</dt><dd>{#if onaccount}<button type="button" class="account-link" aria-label={`Open account ${account.name}`} title="Open account" onclick={() => onaccount(account!)}><AccountName {account} /><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg></button>{:else}<AccountName {account} />{/if}</dd></div>
        {/if}
        {#if quantity !== null}<div><dt>Confirmed amount</dt><dd><ExactNumber text={shortQuantity(quantity)} exact={new Decimal(quantity).toFixed()} />{#if quantityUnit}{' '}<small>{quantityUnit}</small>{/if}</dd></div>{/if}
        {#if unitPrice || position.valuationMode !== 'manual_total'}
          <div><dt>Unit price</dt><dd>{#if unitPrice}<ExactNumber text={shortPrice(unitPrice, position.currency)} exact={exact(unitPrice)} />{:else}Not available{/if} <small class="fact-note">{modeLabel}</small></dd></div>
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

{#if position.closed}<p class="notice">Closed position. Its current quantity and value are zero; saved history remains in the chart.</p>{/if}
{#if account?.archived}<p class="notice">This account is archived. Its positions are excluded from the current portfolio total.</p>{:else if !position.closed && item && !item.includedInTotal}<p class="notice">Already included in the account total. This position explains part of that balance and is not added again.</p>{/if}
{#if !position.closed && item?.stale}
  <div class="notice warning">
    {#if item.source === 'manual'}
      <strong>Is this value still right?</strong>
      <p>You last confirmed it {relativeTime(item.priceObservedAt ?? position.observedAt)} ({dateTime(item.priceObservedAt ?? position.observedAt, data.settings)}). Hand-entered values ask for a check after {confirmationDays(position.assetType)} days so your net worth does not drift unnoticed. If nothing changed, choose Confirm unchanged; otherwise edit the value.</p>
    {:else if item.source === 'debank' || walletAmountStale}
      <strong>{position.stale ? 'Not in the latest DeBank sync' : 'DeBank data is out of date'}</strong>
      <p>{position.stale ? 'DeBank no longer lists this position, but the wallet rows did not add up to its total, so it is kept until a sync confirms it is gone.' : 'The last successful sync is more than a day old. Sync the wallet from Accounts.'}</p>
    {:else}
      <strong>Price is out of date</strong>
      <p>The latest market price is from {dateTime(item.priceObservedAt, data.settings)}. Quotes refresh automatically every hour.</p>
    {/if}
  </div>
{/if}

{#if hasCards}<div class="asset-sections">
  {#if investment && position.entryPrice !== undefined}
    <section class="asset-card" aria-labelledby="investment-heading">
      <h3 id="investment-heading">Investment</h3>
      <dl class="ledger">
        <div><dt>{profitFeePercent || feePercent ? 'Value before commissions' : 'Current value'}</dt><dd>{money(investment.grossValue)}</dd></div>
        {#if profitFeePercent}<div><dt>Profit commission <small>{position.profitFeePercent}% of gain</small></dt><dd>{deduction(investment.profitFee)}</dd></div>{/if}
        {#if feePercent}<div><dt>General commission <small>{position.feePercent}% of invested</small></dt><dd>{deduction(investment.fee)}</dd></div>{/if}
        {#if profitFeePercent || feePercent}<div class="subtotal"><dt>Net proceeds</dt><dd>{money(investment.netValue)}</dd></div>{/if}
        <div><dt>Invested {#if quantity !== null}<small><ExactNumber text={shortQuantity(quantity)} exact={new Decimal(quantity).toFixed()} /> × <ExactNumber text={shortPrice(position.entryPrice, position.currency)} exact={new Decimal(position.entryPrice).toFixed()} /> entry price</small>{:else}<small>{shortPrice(position.entryPrice, position.currency)} entry price</small>{/if}</dt><dd>{deduction(investment.invested)}</dd></div>
        <div class="total"><dt>Net profit / loss</dt><dd class:positive={profit?.gt(0)} class:negative={profit?.lt(0)}>{profit?.gt(0) ? '+' : ''}{money(investment.profit)}{#if roi !== null}<span class="roi" title="Net profit divided by invested capital, after exit commissions">{roi.gt(0) ? '+' : ''}{formatQuantity(roi.toFixed())}%</span>{/if}</dd></div>
      </dl>
      {#if profitFeePercent || feePercent}<p class="card-note">Both commissions are deducted at exit. Profit commission applies to positive gains before the general commission.</p>{/if}
    </section>
  {/if}
  {#if position.kind === 'defi'}
    <section class="asset-card">
      <h3>{position.protocol ?? 'DeFi position'}</h3>
      <p class="card-lead">{chain?.name ?? position.chainId ?? 'Network not specified'}{position.pool ? ` · ${position.pool}` : ''}</p>
      {#if position.breakdown}
        <dl class="ledger">
          <div><dt>Supply</dt><dd>{estimateMoney(position.breakdown.supplyUsd, item)}</dd></div>
          <div><dt>Debt</dt><dd>{estimateMoney(position.breakdown.debtUsd, item)}</dd></div>
          <div><dt>Rewards</dt><dd>{estimateMoney(position.breakdown.rewardsUsd, item)}</dd></div>
        </dl>
        <p class="card-note">Components explain the net position and are not counted again.</p>
      {:else}<p class="card-note">Supply and debt breakdown is unavailable.</p>{/if}
    </section>
  {/if}
  {#if instrument?.contractAddress}
    <section class="asset-card">
      <h3>Token identity</h3>
      <dl class="stacked">
        <div><dt>Network</dt><dd>{chain?.name ?? instrument.chainId}</dd></div>
        <div><dt>Contract address</dt><dd><ContractAddress address={instrument.contractAddress} chainId={instrument.chainId ?? position.chainId} /></dd></div>
      </dl>
      <p class="card-note">The icon is a visual aid and does not verify a token.</p>
    </section>
  {:else if instrument?.native}
    <section class="asset-card">
      <h3>Token identity</h3>
      <p class="card-lead">Native asset · {chain?.name ?? instrument.chainId}. This asset has no ERC-20 contract.</p>
    </section>
  {/if}
  {#if position.note}<section class="asset-card"><h3>Note</h3><p class="user-note">{position.note}</p></section>{/if}
</div>{/if}
<details class="asset-card valuation-details">
  <summary>Valuation details</summary>
  <dl class="ledger">
    <div><dt>Source</dt><dd>{sourceLabel}</dd></div>
    <div><dt>Price observed</dt><dd>{dateTime(item?.priceObservedAt, data.settings)}</dd></div>
    {#if position.currency !== 'USD' || item?.fxRate !== '1'}<div><dt>Applied FX · USD per {position.currency}</dt><dd>{#if item?.fxRate}<ExactNumber text={shortQuantity(item.fxRate)} exact={exact(item.fxRate)} />{:else}Not available{/if}</dd></div>{/if}
    {#if instrument?.exchange}<div><dt>Exchange</dt><dd>{instrument.exchange}</dd></div>{/if}
    {#if instrument?.isin}<div><dt>ISIN</dt><dd>{instrument.isin}</dd></div>{/if}
    {#if instrument?.providerId}<div><dt>Verified provider ID</dt><dd>{instrument.provider} / {instrument.providerId}</dd></div>{/if}
  </dl>
</details>

{#if error}<p class="form-error" role="alert">{error}</p>{/if}
{#if closing}<div class="notice warning"><strong>Close this position?</strong><p>Its current quantity and value will become zero. Saved history stays available.</p><div class="inline-actions"><button class="button secondary" onclick={() => closing = false}>Keep position</button><button class="button danger" disabled={busy} onclick={() => run(onclose)}>Confirm close</button></div></div>{/if}
{#if !position.closed && position.source === 'manual'}<div class="form-actions split"><button class="button danger-text" disabled={busy} onclick={() => closing = true}>Close position</button><div class="inline-actions"><button class="button secondary" disabled={busy} onclick={() => run(onconfirm)}>Confirm unchanged</button><button class="button primary" onclick={onedit}>Edit position</button></div></div>{/if}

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
  .asset-card .card-note { margin-top: 10px; color: var(--muted); font-size: 11px; line-height: 1.5; }
  .ledger > div { display: flex; justify-content: space-between; align-items: baseline; gap: 16px; padding: 6px 0; }
  .ledger > div + div { border-top: 1px dashed var(--line); }
  .ledger dt { margin: 0; color: var(--ink); font-size: 13px; }
  .ledger dt small { display: block; color: var(--muted); font-size: 11px; }
  .ledger dd { flex-shrink: 0; max-width: 60%; font-size: 13px; text-align: right; overflow-wrap: anywhere; }
  .ledger > .subtotal, .ledger > .total { border-top: 1px solid var(--ink); }
  .ledger > .subtotal dt, .ledger > .subtotal dd, .ledger > .total dt { font-weight: 600; }
  .ledger > .total dt { white-space: nowrap; }
  .ledger > .total dd { display: inline-flex; flex-wrap: wrap; justify-content: flex-end; align-items: baseline; gap: 4px 8px; font-size: 15px; font-weight: 650; }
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
