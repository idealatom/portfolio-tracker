<script lang="ts">
  import { bitcoinFormatLabels } from '#lib/domain/bitcoin.ts';
  import { checksumAddress } from '#lib/domain/index.ts';
  import type { PortfolioData, Snapshot } from '#lib/domain/types.ts';
  import { refreshProblemMessage } from '#lib/shared/refresh-errors.ts';
  import HistoryChart from './HistoryChart.svelte';
  import { accountLabels, dateTime, estimateMoney } from './display';
  import { formatShare, type AccountRow } from './account-rows.ts';
  /** An account card's body: its value over time, the facts behind it and its sync status. Its actions sit in the title row. */
  let { row, data, onrange }: { row: AccountRow; data: PortfolioData; onrange: (from: string, to: string, details: boolean) => Promise<Snapshot[]> } = $props();
  let account = $derived(row.account);
  let synced = $derived(account.source !== 'manual');
  let source = $derived(account.source === 'debank' ? 'DeBank sync' : account.source === 'bitcoin' ? 'Bitcoin mainnet, confirmed only' : account.source === 'binance' ? 'Binance sync · Spot, Funding, Simple Earn' : 'Entered by hand');
  let holdings = $derived(account.valuationMode === 'account_total' && account.source === 'manual' ? 'One net value' : `${row.positions.length}`);
  /** What the last attempt means and when the next one can run. A wait only explains itself; a problem is a warning. */
  let explanation = $derived(row.withoutSlot ? refreshProblemMessage({ source: 'debank', code: 'wallet_limit' })
    : row.problem ? refreshProblemMessage(row.problem) : row.waiting ? refreshProblemMessage(row.waiting) : undefined);
  let nextAttempt = $derived(row.putOff ? 'Next attempt after' : row.waiting?.code === 'frequency' ? 'Next automatic sync' : row.problem ? 'Retry after' : 'Next attempt after');
</script>

<div class="account-chart"><HistoryChart title={account.archived ? 'Account value · archived' : 'Account value'} current={{ valueUsd: row.shownValue, precision: row.value?.precision, roundingErrorUsd: row.value?.roundingErrorUsd }} snapshots={data.snapshots} {onrange} historyStartedAt={data.settings.observationStartedAt} settings={data.settings} accountId={account.id} /></div>

<section class="account-card" aria-label="Account details">
  <dl class="account-facts">
    <div><dt>Type</dt><dd>{accountLabels[account.kind]}</dd></div>
    <div><dt>Balance source</dt><dd>{source}</dd></div>
    <div><dt>Share of portfolio</dt><dd>{row.share !== null ? formatShare(row.share) : '—'}</dd></div>
    <div><dt>{holdings === 'One net value' ? 'Valuation' : 'Positions'}</dt><dd>{holdings}</dd></div>
    <div><dt>{synced ? 'Last successful sync' : 'Balance checked'}</dt><dd class:overdue={row.overdue}>{dateTime(synced ? row.lastSync?.fetchedAt : row.updated, data.settings)}</dd></div>
    {#if row.lastSync?.sourceAge}<div><dt>Source age</dt><dd>{row.lastSync.sourceAge}</dd></div>{/if}
    {#if account.source === 'bitcoin'}
      {#if account.bitcoinScanMode && account.bitcoinScanMode !== 'auto'}<div><dt>Address format</dt><dd>{bitcoinFormatLabels[account.bitcoinScanMode]}</dd></div>
      {:else if row.lastSync}<div><dt>Activity found</dt><dd>{row.lastSync.bitcoinFormats?.length ? row.lastSync.bitcoinFormats.map((format) => bitcoinFormatLabels[format]).join(', ') : 'None within the scan gap'}</dd></div>{/if}
    {/if}
    {#if account.kind === 'evm' && account.address}
      <div class="wide-fact"><dt>Address</dt><dd><a class="wallet-address monospace" href={`https://debank.com/profile/${account.address}`} target="_blank" rel="noopener noreferrer" title={checksumAddress(account.address)}>{checksumAddress(account.address)}<span>DeBank ↗</span></a></dd></div>
    {/if}
  </dl>

  {#if synced}
    <div class="sync-status" aria-live="polite">
      <span class="status-badge" class:warning={row.status.tone === 'warning'}>{row.status.label || 'Last sync successful'}</span>
      {#if explanation}<p class:warning={!!row.problem || row.withoutSlot}>{explanation}</p>{/if}
      {#if row.syncs && row.retryAfter}<p>{nextAttempt}: {dateTime(row.retryAfter, data.settings)}</p>{/if}
      {#if account.syncPaused && !account.archived}<p>The last recorded balances stay in the portfolio. Market prices still update.</p>{/if}
    </div>
  {:else if row.overdue}
    <p class="account-note warning">{row.status.hint} Confirm or edit the balances below to mark them as checked.</p>
  {/if}
  {#if row.unitemized}<p class="account-note">{estimateMoney(row.unitemized.valueUsd, row.unitemized)} of the account total is not broken down into positions.</p>{/if}
  {#if row.sameNames.length}<p class="account-note">Same name as {row.sameNames.map(item => `“${item.name}”${item.archived ? ' (archived)' : ''}`).join(', ')}. Compare the account details before deleting anything.</p>{/if}
</section>

<style>
  /* The title row already spaces the chart from the top. */
  .account-chart :global(.chart-panel) { margin-top: 0; }
  .account-card { display: grid; gap: 10px; margin: 12px 0 20px; }
  .account-facts { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 10px 24px; margin: 0; padding: 14px 16px; background: var(--surface-subtle); border: 1px solid var(--line-soft); border-radius: var(--radius); }
  .account-facts div { min-width: 0; }
  .account-facts .wide-fact { grid-column: 1 / -1; }
  .account-facts dt { color: var(--muted); font-size: 11px; margin-bottom: 2px; }
  .account-facts dd { margin: 0; font-size: 13px; overflow-wrap: anywhere; }
  .account-facts dd.overdue { color: var(--warning); }
  .wallet-address { display: inline-flex; flex-wrap: wrap; gap: 8px; font-size: 12px; overflow-wrap: anywhere; }
  .sync-status { display: grid; justify-items: start; gap: 6px; }
  /* Labels are written in sentence case; the shared badge would capitalise every word. */
  .sync-status .status-badge { text-transform: none; }
  .sync-status p, .account-note { margin: 0; font-size: 12px; color: var(--muted); }
  .sync-status p.warning, .account-note.warning { color: var(--warning-ink); }
  @media (max-width: 700px) {
    .account-facts { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 16px; padding: 12px 14px; }
  }
</style>
