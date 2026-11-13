<script lang="ts">
  import type { PortfolioData, PortfolioValuation, Position, Snapshot } from '#lib/domain/types.ts';
  import { confirmationDays, Decimal, evaluatePosition, formatMoney, formatQuantity } from '#lib/domain/index.ts';
  import AssetIcon from './AssetIcon.svelte';
  import ContractAddress from './ContractAddress.svelte';
  import AccountName from './AccountName.svelte';
  import { chainById } from '#lib/catalog.ts';
  import PositionAvailability from './PositionAvailability.svelte';
  import HistoryChart from './HistoryChart.svelte';
  import { dateTime, modeLabels, estimateMoney, relativeTime } from './display';
  let { position, data, valuation, busy, onedit, onconfirm, onclose, onrange }: { position: Position; data: PortfolioData; valuation: PortfolioValuation; busy: boolean; onedit: () => void; onconfirm: () => Promise<void>; onclose: () => Promise<void>; onrange: (from: string, to: string, details: boolean) => Promise<Snapshot[]> } = $props();
  let item = $derived(valuation.items.find((item) => item.positionId === position.id));
  let investment = $derived(position.entryPrice !== undefined ? evaluatePosition(position, data.instruments, data.quotes).investment : undefined);
  let instrument = $derived(position.privateInstrument ?? data.instruments.find((item) => item.id === position.instrumentId));
  let chain = $derived(chainById(instrument?.chainId ?? position.chainId ?? ''));
  let sourceLabel = $derived((item?.source ?? position.source) === 'debank' ? 'DeBank sync' : item?.source === 'market' ? `Market quote · ${item.priceKind}` : item?.priceKind === 'missing' ? 'Manual · price missing' : 'Manual entry');
  let error = $state('');
  let closing = $state(false);
  async function run(action: () => Promise<void>) { error = ''; try { await action(); } catch (cause) { error = cause instanceof Error ? cause.message : 'The action could not be completed.'; } }
</script>

<div class="detail-summary"><AssetIcon {position} {instrument} large /><div><span class="eyebrow">{position.direction === 'liability' ? 'Liability' : position.feePercent || position.profitFeePercent ? 'Value after exit commissions' : 'Current value'}</span><strong>{estimateMoney(position.closed ? '0' : item?.valueUsd ?? null, item)}</strong><span class="muted"><AccountName account={data.accounts.find((account) => account.id === position.accountId)} /> · {position.valuationMode === 'market' && investment && item?.source === 'manual' ? 'Entry price · not yet quoted' : modeLabels[position.valuationMode]}</span></div></div>
{#if position.closed}<p class="notice">Closed position. Its current quantity and value are zero; saved history remains below.</p>{/if}
{#if data.accounts.find((account) => account.id === position.accountId)?.archived}<p class="notice">This account is archived. Its positions are excluded from the current portfolio total.</p>{:else if !position.closed && item && !item.includedInTotal}<p class="notice">Already included in the account total. This position explains part of that balance and is not added again.</p>{/if}
{#if !position.closed && item?.stale}
  <div class="notice warning">
    {#if item.source === 'manual'}
      <strong>Is this value still right?</strong>
      <p>You last confirmed it {relativeTime(item.priceObservedAt ?? position.observedAt)} ({dateTime(item.priceObservedAt ?? position.observedAt, data.settings)}). Hand-entered values ask for a check after {confirmationDays(position.assetType)} days so your net worth does not drift unnoticed. If nothing changed, choose Confirm unchanged; otherwise edit the value.</p>
    {:else if item.source === 'debank'}
      <strong>{position.stale ? 'Not in the latest DeBank sync' : 'DeBank data is out of date'}</strong>
      <p>{position.stale ? 'DeBank no longer lists this position, but the wallet rows did not add up to its total, so it is kept until a sync confirms it is gone.' : 'The last successful sync is more than a day old. Sync the wallet from Accounts.'}</p>
    {:else}
      <strong>Price is out of date</strong>
      <p>The latest market price is from {dateTime(item.priceObservedAt, data.settings)}. Quotes refresh automatically every hour.</p>
    {/if}
  </div>
{/if}
<dl class="detail-grid">
  <div><dt>Confirmed amount</dt><dd>{formatQuantity(position.closed ? '0' : position.quantity)}</dd></div>
  {#if item?.unitPrice || position.valuationMode !== 'manual_total'}<div><dt>Unit price</dt><dd>{item?.unitPrice ? `${formatQuantity(new Decimal(item.unitPrice).times(item.quoteUnitFactor ?? '1').toFixed())} ${position.currency}` : 'Not available'}</dd></div>{/if}
  <div><dt>Availability</dt><dd><PositionAvailability {position} settings={data.settings} /></dd></div>
  <div><dt>Balance confirmed</dt><dd>{dateTime(position.observedAt, data.settings)}</dd></div>
  {#if position.withdrawalRestriction}<div class="wide"><dt>Withdrawal restrictions</dt><dd>{position.withdrawalRestriction}</dd></div>{/if}
</dl>
<details class="form-details valuation-details"><summary>Valuation details</summary><dl class="detail-grid">
  <div><dt>Source</dt><dd>{sourceLabel}</dd></div>
  <div><dt>Price observed</dt><dd>{dateTime(item?.priceObservedAt, data.settings)}</dd></div>
  {#if position.currency !== 'USD' || item?.fxRate !== '1'}<div><dt>Applied FX · USD per {position.currency}</dt><dd>{item?.fxRate ?? 'Not available'}</dd></div>{/if}
  {#if instrument?.exchange}<div><dt>Exchange</dt><dd>{instrument.exchange}</dd></div>{/if}
  {#if instrument?.isin}<div><dt>ISIN</dt><dd>{instrument.isin}</dd></div>{/if}
  {#if instrument?.providerId}<div><dt>Verified provider ID</dt><dd>{instrument.provider} / {instrument.providerId}</dd></div>{/if}
</dl></details>
{#if instrument?.contractAddress}<div class="identity-block"><h3>Token identity</h3><dl><dt>Network</dt><dd>{chain?.name ?? instrument.chainId}</dd><dt>Contract address</dt><dd><ContractAddress address={instrument.contractAddress} chainId={instrument.chainId ?? position.chainId} /></dd></dl><p class="muted">The icon is a visual aid and does not verify a token.</p></div>{:else if instrument?.native}<p class="notice">Native asset · {chain?.name ?? instrument.chainId}. This asset has no ERC-20 contract.</p>{/if}
{#if position.kind === 'defi'}<div class="identity-block"><h3>{position.protocol ?? 'DeFi position'}</h3><p>{chain?.name ?? position.chainId ?? 'Network not specified'}{position.pool ? ` · ${position.pool}` : ''}</p>{#if position.breakdown}<dl class="detail-grid"><div><dt>Supply</dt><dd>{estimateMoney(position.breakdown.supplyUsd, item)}</dd></div><div><dt>Debt</dt><dd>{estimateMoney(position.breakdown.debtUsd, item)}</dd></div><div><dt>Rewards</dt><dd>{estimateMoney(position.breakdown.rewardsUsd, item)}</dd></div></dl><small>Components explain the net position and are not counted again.</small>{:else}<p class="muted">Supply and debt breakdown is unavailable.</p>{/if}</div>{/if}
{#if investment && position.entryPrice !== undefined}
  <div class="identity-block"><h3>Investment</h3><dl class="detail-grid">
    <div><dt>Entry price per unit</dt><dd>{formatQuantity(position.entryPrice)} {position.currency}</dd></div>
    <div><dt>Invested amount</dt><dd>{formatMoney(investment.invested, position.currency)}</dd></div>
    <div><dt>Value before commissions</dt><dd>{formatMoney(investment.grossValue, position.currency)}</dd></div>
    <div><dt>General commission · {position.feePercent ?? '0'}%</dt><dd>{formatMoney(investment.fee, position.currency)}</dd></div>
    <div><dt>Profit commission · {position.profitFeePercent ?? '0'}%</dt><dd>{formatMoney(investment.profitFee, position.currency)}</dd></div>
    <div><dt>Net proceeds</dt><dd>{formatMoney(investment.netValue, position.currency)}</dd></div>
    <div><dt>Net profit / loss</dt><dd class="profit" class:positive={Number(investment.profit) > 0} class:negative={Number(investment.profit) < 0}>{Number(investment.profit) > 0 ? '+' : ''}{formatMoney(investment.profit, position.currency)}</dd></div>
  </dl><p class="muted">Both commissions are deducted at exit. Profit commission applies to positive gains before the general commission.</p></div>
{/if}
{#if position.note}<div class="identity-block"><h3>Note</h3><p class="user-note">{position.note}</p></div>{/if}
<HistoryChart title="Value history" snapshots={data.snapshots} settings={data.settings} positionId={position.id} historyStartedAt={data.settings.observationStartedAt} {onrange} />
{#if error}<p class="form-error" role="alert">{error}</p>{/if}
{#if closing}<div class="notice warning"><strong>Close this position?</strong><p>Its current quantity and value will become zero. Saved history stays available.</p><div class="inline-actions"><button class="button secondary" onclick={() => closing = false}>Keep position</button><button class="button danger" disabled={busy} onclick={() => run(onclose)}>Confirm close</button></div></div>{/if}
{#if !position.closed && position.source === 'manual'}<div class="form-actions split"><button class="button danger-text" disabled={busy} onclick={() => closing = true}>Close position</button><div class="inline-actions"><button class="button secondary" disabled={busy} onclick={() => run(onconfirm)}>Confirm unchanged</button><button class="button primary" onclick={onedit}>Edit position</button></div></div>{/if}

<style>
  .profit { font-weight: 600; }
  .profit.positive { color: var(--accent); }
  .wide { grid-column: 1 / -1; }
  .valuation-details { margin-bottom: 4px; }
  .valuation-details .detail-grid { padding-top: 0; }
</style>
