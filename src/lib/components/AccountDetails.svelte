<script lang="ts">
  import { bitcoinFormatLabels } from '#lib/domain/bitcoin.ts';
  import type { Account, PortfolioData, Snapshot } from '#lib/domain/types.ts';
  import { refreshProblemMessage } from '#lib/shared/refresh-errors.ts';
  import CopyButton from './CopyButton.svelte';
  import WalletActivity from './WalletActivity.svelte';
  import HistoryChart from './HistoryChart.svelte';
  import { accountLabels, dateTime, estimateMoney } from './display';
  import { accountKey, formatShare, type AccountRow } from './account-rows.ts';
  /**
   * An account card's body, the same for every type: one summary line, the wallet's address or key, its sync status,
   * then its value over time. Its actions sit in the title row.
   */
  let { row, data, onrange, onaccount }: { onaccount: (account: Account) => void; row: AccountRow; data: PortfolioData; onrange: (from: string, to: string, details: boolean) => Promise<Snapshot[]> } = $props();
  let account = $derived(row.account);
  let synced = $derived(account.source !== 'manual');
  let key = $derived(accountKey(account));
  let source = $derived(account.source === 'bitcoin' ? 'Bitcoin mainnet sync' : row.provider ? `${row.provider} sync` : 'Entered by hand');
  let holdings = $derived(account.valuationMode === 'account_total' && account.source === 'manual' && !row.positions.length ? 'One net value'
    : `${row.positions.length} ${row.positions.length === 1 ? 'asset' : 'assets'}`);
  let checkedAt = $derived(synced ? row.lastSync?.fetchedAt : row.updated);
  /** Formats a Bitcoin scan covers: the one chosen, or those where the last scan found activity. */
  let formats = $derived(account.source !== 'bitcoin' ? null : account.bitcoinScanMode && account.bitcoinScanMode !== 'auto' ? bitcoinFormatLabels[account.bitcoinScanMode]
    : row.lastSync ? row.lastSync.bitcoinFormats?.length ? `Activity: ${row.lastSync.bitcoinFormats.map((format) => bitcoinFormatLabels[format]).join(', ')}` : 'No activity within the scan gap' : 'Automatic address format');
  /** What the last attempt means and when the next one can run. A wait only explains itself; a problem is a warning. */
  let explanation = $derived(row.withoutSlot ? refreshProblemMessage({ source: 'debank', code: 'wallet_limit' })
    : row.problem ? refreshProblemMessage(row.problem) : row.waiting ? refreshProblemMessage(row.waiting) : undefined);
  /** A wait for the schedule is how sync normally runs, so only its next time is worth showing. */
  let explained = $derived(row.waiting?.code === 'frequency' && !row.problem && !row.withoutSlot ? undefined : explanation);
  let nextAttempt = $derived(row.putOff ? 'Next attempt after' : row.waiting?.code === 'frequency' ? 'Next automatic sync' : row.problem ? 'Retry after' : 'Next attempt after');
</script>

<section class="account-summary" aria-label="Account details">
  <p class="summary-line">
    <span>{accountLabels[account.kind]}</span>
    <span>{source}</span>
    {#if formats}<span>{formats}</span>{/if}
    <span>{holdings}</span>
    {#if row.share !== null}<span>{formatShare(row.share)} of portfolio</span>{/if}
    <span class="account-checked" class:overdue={row.overdue}>{checkedAt ? `${synced ? 'Synced' : 'Checked'} ${dateTime(checkedAt, data.settings)}` : synced ? 'Not synced yet' : 'Not checked yet'}</span>
  </p>
  {#if key}
    <div class="account-key">
      <span class="key-label">{key.label}</span>
      <span class="key-value monospace">{key.full}</span>
      <CopyButton value={key.full} label={`Copy ${key.label.toLowerCase()}`} notice={`${key.label} copied.`} size={15} />
      {#if key.href}<a class="text-link" href={key.href} target="_blank" rel="noopener noreferrer">DeBank ↗</a>{/if}
    </div>
  {/if}
  {#if synced}
    <div class="sync-line" aria-live="polite">
      <span class="status-badge" class:warning={row.status.tone === 'warning'}>{row.status.label || 'Last sync successful'}</span>
      {#if explained}<span class:warning={!!row.problem || row.withoutSlot}>{explained}</span>{/if}
      {#if row.syncs && row.retryAfter}<span>{nextAttempt}: {dateTime(row.retryAfter, data.settings)}</span>{/if}
      {#if row.lastSync?.sourceAge}<span>DeBank data age: {row.lastSync.sourceAge}</span>{/if}
    </div>
  {:else if row.overdue}
    <p class="account-note warning">{row.status.hint} Confirm or edit the balances below to mark them as checked.</p>
  {/if}
  {#if row.unitemized}<p class="account-note">{estimateMoney(row.unitemized.valueUsd, row.unitemized)} of the account total is not broken down into positions.</p>{/if}
  {#if row.sameNames.length}<p class="account-note">Same name as {row.sameNames.map(item => `“${item.name}”${item.archived ? ' (archived)' : ''}`).join(', ')}. Compare the account details before deleting anything.</p>{/if}
</section>

{#if account.kind === 'evm'}<WalletActivity {data} accountId={account.id} {onaccount} />{/if}

<div class="account-chart"><HistoryChart title={account.archived ? 'Account value · archived' : 'Account value'} current={{ valueUsd: row.shownValue, precision: row.value?.precision, roundingErrorUsd: row.value?.roundingErrorUsd }} snapshots={data.snapshots} {onrange} historyStartedAt={data.settings.observationStartedAt} settings={data.settings} accountId={account.id} /></div>

<style>
  .account-summary { display: grid; gap: 8px; margin: -8px 0 16px; font-size: 12px; color: var(--muted); }
  /* One line of facts with dots between them; a wrapped line ends on a dot rather than starting with one. */
  .summary-line { margin: 0; font-size: 13px; line-height: 1.6; }
  .summary-line > span { white-space: nowrap; }
  .summary-line > span:not(:last-child)::after { content: '·'; margin: 0 4px 0 8px; color: var(--icon); }
  .summary-line .overdue { color: var(--warning); }
  .account-key { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; min-width: 0; }
  .key-label { color: var(--muted); }
  .key-value { color: var(--ink); font-size: 12px; overflow-wrap: anywhere; min-width: 0; }
  .sync-line { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; }
  /* Labels are written in sentence case; the shared badge would capitalise every word. */
  .sync-line .status-badge { text-transform: none; }
  .sync-line .warning, .account-note.warning { color: var(--warning-ink); }
  .account-note { margin: 0; font-size: 12px; }
  /* The summary already spaces the chart from the title. */
  .account-chart :global(.chart-panel) { margin-top: 0; }
  .account-chart { margin-bottom: 20px; }
  /* A long key takes a line of its own under its label and copy button. */
  @media (max-width: 700px) {
    .key-value { order: 3; flex-basis: 100%; }
  }
</style>
