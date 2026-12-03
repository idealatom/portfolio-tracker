<script lang="ts">
  import { onMount } from 'svelte';
  import { Decimal } from '#lib/domain/decimal.ts';
  import { portfolio } from '#lib/client/portfolio.svelte.ts';
  import { evmHistoryNetwork, supportsChainHistory, type HoldingHistory, type HoldingHistoryPoint } from '#lib/domain/holding-history.ts';
  import type { Account, Instrument, Position } from '#lib/domain/types.ts';
  import TokenMovements from './TokenMovements.svelte';
  import ActionIcon from './ActionIcon.svelte';
  import DecimalInput from './DecimalInput.svelte';
  import ExactNumber from './ExactNumber.svelte';
  import { calendarDate, formatMoney, relativeTime, shortPrice, shortQuantity } from './display';

  let { position, account, instrument, busy, points = $bindable([]), onshowall }: {
    position: Position; account?: Account; instrument?: Instrument; busy: boolean;
    points: HoldingHistoryPoint[]; onshowall: () => void;
  } = $props();
  let operation = $state<'load' | 'save' | 'preview' | 'import' | null>('load');
  let form = $state<'manual' | 'chain' | null>(null);
  let day = $state(''), quantity = $state(''), price = $state('');
  let error = $state(''), message = $state('');
  let loaded = $state(false);
  let limit = $state(6);
  let preview = $state.raw<(HoldingHistory & { previewId: string }) | null>(null);
  let previewLimit = $state(6);
  let missingPrices = $derived(preview?.points.filter(point => point.unitPriceUsd === null).length ?? 0);
  let chain = $derived(supportsChainHistory(position, account, instrument));
  let bitcoin = $derived(account?.kind === 'bitcoin');
  let unit = $derived(instrument?.symbol || (position.assetType === 'cash' ? position.currency : ''));
  let usdCash = $derived(position.valuationMode === 'fx' && position.currency === 'USD');
  let firstPositive = $derived(points.find(point => Number(point.quantity) > 0));
  let lastPeriod = $derived.by(() => {
    let entered: string | undefined;
    let completed: { entered: string; exited: string } | undefined;
    for (const point of points) {
      if (new Decimal(point.quantity).gt(0)) entered ??= point.at;
      else if (entered) { completed = { entered, exited: point.at }; entered = undefined; }
    }
    return completed;
  });
  let entries = $derived(points.slice(-limit).reverse());
  let network = $derived(bitcoin ? 'Bitcoin' : evmHistoryNetwork(instrument?.chainId ?? position.chainId)?.name ?? 'Ethereum');
  let sourceName = $derived({ manual: 'Entered by hand', blockscout: network, bitcoin: 'Bitcoin' });
  function difference(points: HoldingHistoryPoint[]) {
    return new Map(points.slice(1).map((point, index) => [point.at, new Decimal(point.quantity).minus(points[index].quantity)]));
  }
  let savedDeltas = $derived(difference(points));
  let previewDeltas = $derived(difference(preview?.points ?? []));
  const today = () => new Date().toISOString().slice(0, 10);
  const stamp = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC', hourCycle: 'h23' });

  async function load() {
    error = ''; operation = 'load';
    try { points = (await portfolio.loadHoldingHistory(position.id)).points; loaded = true; }
    catch (cause) { error = cause instanceof Error ? cause.message : 'Could not load balance history.'; }
    finally { operation = null; }
  }
  onMount(() => { void load(); });

  function openForm(next: 'manual' | 'chain') {
    form = next; error = ''; message = ''; preview = null; previewLimit = 6;
  }

  async function save() {
    if (operation || busy) return;
    operation = 'save'; error = ''; message = '';
    try {
      // Store manually entered calendar days at UTC midnight so they reopen on the same day in every timezone.
      points = (await portfolio.saveHoldingHistory(position.id, day + 'T00:00:00.000Z', quantity, usdCash ? '1' : price || undefined)).points;
      message = 'Dated balance saved.'; form = null; quantity = ''; price = ''; day = '';
      onshowall();
    } catch (cause) { error = cause instanceof Error ? cause.message : 'Could not save this balance.'; }
    finally { operation = null; }
  }

  async function scan() {
    if (operation || busy) return;
    operation = 'preview'; error = ''; message = ''; preview = null;
    try { preview = await portfolio.previewHoldingHistory(position.id); previewLimit = 6; }
    catch (cause) { error = cause instanceof Error ? cause.message : 'Could not preview wallet history.'; }
    finally { operation = null; }
  }

  async function backfill() {
    if (operation || busy || !preview?.points.length) return;
    operation = 'import'; error = ''; message = '';
    try {
      points = (await portfolio.backfillHoldingHistory(position.id, preview.previewId)).points;
      const count = points.filter(point => point.source !== 'manual').length;
      message = count ? `History updated · ${count} on-chain balance ${count === 1 ? 'entry' : 'entries'}.` : 'No on-chain balance changes found for this position.';
      form = null; preview = null; onshowall();
    } catch (cause) { error = cause instanceof Error ? cause.message : 'Could not import wallet history.'; }
    finally { operation = null; }
  }
</script>

{#snippet balanceTable(rows: HoldingHistoryPoint[], label: string, deltas: ReturnType<typeof difference>)}
  <div class="entries">
      <table aria-label={label}>
        <thead><tr><th scope="col">Date (UTC)</th><th scope="col">Quantity{unit ? ` (${unit})` : ''}</th><th scope="col">USD price</th><th scope="col">USD value</th></tr></thead>
        <tbody>{#each rows as point (point.at)}
          {@const delta = deltas.get(point.at)}
          <tr>
          <th scope="row"><time datetime={point.at}>{point.source === 'manual' && point.at.slice(11, 19) === '00:00:00' ? calendarDate(point.at) : stamp.format(new Date(point.at))}</time><small>{sourceName[point.source]}</small></th>
          <td data-label={unit ? `Amount (${unit})` : 'Quantity'}><ExactNumber text={shortQuantity(point.quantity)} exact={point.quantity} />
            {#if delta && !delta.isZero()}<small title="Change from the previous dated balance">{delta.isPositive() ? '+' : '−'}{shortQuantity(delta.abs().toFixed())}</small>{/if}
          </td>
          <td data-label="USD price">{#if point.unitPriceUsd === null}<span class="missing">Unavailable</span>{:else}<ExactNumber text={shortPrice(point.unitPriceUsd)} exact={point.unitPriceUsd} />{/if}</td>
          <td data-label="USD value">{#if point.valueUsd === null}<span class="missing">Unvalued</span>{:else}{formatMoney(point.valueUsd)}{/if}</td>
        </tr>{/each}</tbody>
      </table>
    </div>
{/snippet}

<section class="holding-history" aria-labelledby="holding-heading">
  <div class="history-head">
    <div>
      <h3 id="holding-heading">Holding history</h3>
      {#if firstPositive}<p>First recorded holding · {calendarDate(firstPositive.at)} ({relativeTime(firstPositive.at)})</p>
      {:else}<p>Record how much you held before tracking began.</p>{/if}
      {#if lastPeriod}
        {@const days = Math.floor((Date.parse(lastPeriod.exited) - Date.parse(lastPeriod.entered)) / 86_400_000)}
        <p>Last recorded holding period · {calendarDate(lastPeriod.entered)} – {calendarDate(lastPeriod.exited)} · {days ? days + (days === 1 ? ' day' : ' days') : 'less than one day'}</p>
      {/if}
    </div>
    {#if !form}<div class="history-actions">
      {#if chain}<button type="button" class="button secondary small" disabled={busy || !!operation || !loaded} onclick={() => openForm('chain')}><ActionIcon name="sync" />Import transactions</button>{/if}
      <button type="button" class="button secondary small" disabled={busy || !!operation || !loaded} onclick={() => openForm('manual')}><ActionIcon name="add" />Add dated balance</button>
    </div>{/if}
  </div>
  {#if form === 'manual'}
    <form class="history-form" onsubmit={event => { event.preventDefault(); void save(); }}>
      <div class="date-fields">
        <label>Balance date (UTC)<input type="date" bind:value={day} max={today()} required /></label>
        <label>Quantity held{unit ? ` (${unit})` : ''}<DecimalInput bind:value={quantity} placeholder="0" required /></label>
        {#if !usdCash}<label>Unit price (USD)<DecimalInput bind:value={price} placeholder="Optional" /></label>{/if}
      </div>
      <p>Enter the full balance on that date, including zero after an exit. Saving the same date again updates its manual entry.{usdCash ? '' : ' Leave the price blank to use a historical USD quote when available.'}</p>
      <div class="history-actions"><button type="button" class="button text small" disabled={!!operation} onclick={() => form = null}>Cancel</button><button class="button primary small" disabled={busy || !!operation}>{operation === 'save' ? 'Saving…' : 'Save dated balance'}</button></div>
    </form>
  {:else if form === 'chain'}
    <div class="history-form">
      <strong>{network} transaction import</strong>
      {#if preview}
        {#if preview.points.length}
          <p>{preview.points.length} dated {preview.points.length === 1 ? 'balance' : 'balances'} · {calendarDate(preview.points[0].at)} to {calendarDate(preview.points[preview.points.length - 1].at)}.
            {missingPrices ? `${missingPrices} without a historical USD price.` : 'Each balance has a historical USD price.'}</p>
          <TokenMovements points={preview.points} {unit} positionId={position.id} />
          {@render balanceTable(preview.points.slice(-previewLimit).reverse(), 'Import preview', previewDeltas)}
          {#if preview.points.length > previewLimit}<button type="button" class="text-link" onclick={() => previewLimit += 30}>Show older preview entries ({preview.points.length - previewLimit})</button>{/if}
          <p>Apply to replace this asset’s imported history. Your hand-entered balances are kept.</p>
        {:else}<p>No confirmed balance changes were found for this asset. Its saved history is unchanged.</p>{/if}
      {:else}
        <p>{bitcoin ? 'Scan the public addresses derived from this wallet’s account key for confirmed transactions.' : instrument?.native ? 'Read confirmed native balance changes for this wallet on Blockscout.' : 'Find transfer blocks on Blockscout and verify the wallet’s token balance at each block through a network archive node.'} Review dates, quantities and available prices before applying.</p>
        {#if portfolio.demo}<p>Wallet lookups require the running server. You can add a dated balance in this demo.</p>{/if}
      {/if}
      <div class="history-actions">
        <button type="button" class="button text small" disabled={!!operation} onclick={() => { form = null; preview = null; error = ''; }}>Cancel</button>
        {#if preview}<button type="button" class="button secondary small" disabled={busy || !!operation} onclick={scan}>Scan again</button>{/if}
        {#if preview?.points.length}<button type="button" class="button primary small" disabled={busy || !!operation} onclick={backfill}>{operation === 'import' ? 'Applying…' : 'Apply history'}</button>
        {:else if !preview}<button type="button" class="button primary small" disabled={portfolio.demo || busy || !!operation} onclick={scan}>{operation === 'preview' ? 'Scanning transactions…' : 'Preview transactions'}</button>{/if}
      </div>
    </div>
  {:else if loaded && !points.length && (account?.kind === 'evm' || account?.kind === 'bitcoin') && !chain}
    <p class="history-note">Automatic transaction history is unavailable for this position. Add a dated balance from your wallet records.</p>
  {/if}
  {#if operation === 'load'}<p class="history-note" role="status">Loading balance history…</p>{/if}
  {#if error}<div class="form-error" role="alert">{error}{#if !loaded}<button type="button" class="text-link" onclick={load}>Try again</button>{/if}</div>{/if}
  {#if message}<p class="history-result" role="status">{message}</p>{/if}
  {#if points.length}
    <TokenMovements {points} {unit} positionId={position.id} onsave={updated => points = updated} />
    {@render balanceTable(entries, 'Dated balances', savedDeltas)}
    {#if points.length > limit}<button type="button" class="text-link show-more" onclick={() => limit += 30}>Show older balances ({points.length - limit})</button>{/if}
    <p class="history-note">Dated balances appear on this asset’s chart. Account and portfolio totals use their saved snapshots.</p>
  {/if}
</section>

<style>
  .holding-history { padding: 16px 18px; margin: 0 0 14px; border: 1px solid var(--line); border-radius: var(--radius); }
  .history-head, .history-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .history-head { justify-content: space-between; gap: 12px; }
  .history-head h3, .history-form strong { font-size: 14px; font-weight: 650; }
  .history-head p, .history-note, .history-form p { color: var(--muted); font-size: 12px; line-height: 1.55; }
  .history-head p { margin-top: 3px; }
  .history-form { margin-top: 14px; background: var(--fill); padding: 14px; border-radius: 8px; display: grid; gap: 10px; }
  .history-form .history-actions { justify-content: flex-end; }
  .date-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 130px), 1fr)); gap: 10px; }
  .date-fields label, .date-fields input { min-width: 0; }
  .entries { margin-top: 12px; max-width: 100%; overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; font-variant-numeric: tabular-nums; }
  td, th { padding: 8px 5px; text-align: right; border-bottom: 1px solid var(--line); }
  th:first-child { text-align: left; padding-left: 0; }
  td:last-child, th:last-child { padding-right: 0; }
  thead th, small, .missing { color: var(--muted); font-weight: 450; }
  tbody th { font-weight: 550; font-size: 12px; letter-spacing: normal; text-transform: none; white-space: normal; background: transparent; color: var(--ink); }
  tbody small { display: block; font-size: 11px; }
  .holding-history .history-note, .history-result, .show-more, .form-error { margin-top: 10px; }
  .history-result { color: var(--accent-dark); font-size: 12px; }
  .form-error .text-link { margin-left: 8px; }
  @media (max-width: 680px) {
    .holding-history { padding: 14px; }
    thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
    table, tbody { display: block; }
    tbody tr { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px 10px; padding: 8px 0; border-top: 1px solid var(--line); }
    tbody td, tbody th { padding: 0; border: 0; overflow-wrap: anywhere; }
    tbody td:nth-child(3) { text-align: left; }
    td::before { content: attr(data-label); display: block; font-size: 10px; color: var(--muted); }
    .date-fields { grid-template-columns: minmax(0, 1fr); }
    .history-actions :global(.button) { font-size: 12px; padding-inline: 10px; }
  }
</style>
