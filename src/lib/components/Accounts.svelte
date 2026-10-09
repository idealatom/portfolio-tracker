<script lang="ts">
  import AccountName from './AccountName.svelte';
  import { checksumAddress, groupValuation } from '#lib/domain/index.ts';
  import type { Account, PortfolioData, PortfolioValuation } from '#lib/domain/types.ts';
  import type { portfolio } from '#lib/client/portfolio.svelte.ts';
  import { accountLabels, dateTime, estimateMoney } from './display';
  let { data, valuation, busy, refreshRuns, onadd, onedit, onselect, onarchive, onrefresh }: { data: PortfolioData; valuation: PortfolioValuation; busy: boolean; refreshRuns: typeof portfolio.refreshRuns; onadd: (wallet?: boolean) => void; onedit: (account: Account) => void; onselect: (account: Account) => void; onarchive: (account: Account) => Promise<void>; onrefresh: (id: string) => Promise<void> } = $props();
  let archived = $state(false);
  let error = $state('');
  let confirming = $state<string | null>(null);
  let syncing = $state<string | null>(null);
  let refresh = $derived(refreshRuns[0]);
  const syncReasons: Record<string, string> = {
    frequency: 'Automatic sync follows its schedule. Manual sync has no fixed cooldown; source retry times still apply.',
    daily_budget: 'The daily sync allowance has been used. Try again after it resets.',
    executor_busy: 'Another wallet sync is using the browser. Try again after the indicated time.',
    source_stale: 'DeBank returned data older than 5 minutes. Previous values and the last successful sync have been kept.',
    source_age_unknown: 'DeBank did not confirm how fresh its data is. Previous values and the last successful sync have been kept.',
    details_incomplete: 'The total was updated, but DeBank returned an incomplete breakdown.',
    source_unverified: 'Automatic DeBank sync is not configured.'
  };
  let accountValues = $derived(groupValuation(valuation, 'account'));
  async function run(action: () => Promise<void>) { error = ''; try { await action(); } catch (cause) { error = cause instanceof Error ? cause.message : 'The action could not be completed.'; } }
  async function sync(id: string) { syncing = id; await run(() => onrefresh(id)); syncing = null; }
</script>

<section><div class="section-heading"><div><h2>All your places, in one view</h2><p class="muted">Banks, brokers, exchanges and public wallets.</p></div><div class="inline-actions"><button class="button secondary" onclick={() => onadd(true)}>+ Add wallet</button><button class="button primary" onclick={() => onadd()}>+ Add account</button></div></div><label class="check-label archive-toggle"><input type="checkbox" bind:checked={archived} />Show archived accounts</label>
{#if error}<p class="form-error" role="alert">{error}</p>{/if}
<div class="accounts-grid">{#each data.accounts.filter((account) => archived || !account.archived) as account (account.id)}
  {@const value = accountValues.find((item) => item.key === account.id)}
  {@const currentError = refresh?.errors?.find((error) => error.accountId === account.id)}
  {@const sourceError = currentError ?? refresh?.accountErrors?.find((error) => error.accountId === account.id)}
  {@const deferred = refresh?.status === 'deferred' && (currentError || !refresh.errors?.length)}
  {@const retryAfter = deferred && !currentError ? refresh?.nextAvailableAt : sourceError?.retryAfter}
  {@const lastSync = data.observations.filter((item) => item.accountId === account.id && item.source === 'debank').sort((a, b) => b.fetchedAt.localeCompare(a.fetchedAt))[0]}
  <article class="account-card" class:archived={account.archived}><div class="account-card-top"><span class="account-symbol">{account.kind === 'evm' ? '◈' : account.kind === 'bank' ? '▤' : '▥'}</span><span class="eyebrow">{accountLabels[account.kind]}{account.archived ? ' · Archived' : ''}</span><button class="icon-button" aria-label={`Edit ${account.name}`} onclick={() => onedit(account)}>⋯</button></div><button class="account-title" onclick={() => onselect(account)}><AccountName {account} /><span aria-hidden="true">↗</span></button><strong class="account-value">{account.archived ? 'Archived' : estimateMoney(value?.valueUsd ?? null, value)}</strong>{#if value?.missingCount}<span class="status-badge warning">Valued portion · {value.missingCount} unvalued</span>{/if}<p class="muted">{data.positions.filter((position) => position.accountId === account.id && !position.closed).length} active positions · {account.valuationMode === 'account_total' ? 'Single net valuation' : 'Individual positions'}</p>
  {#if account.kind === 'evm' && account.address}<a class="wallet-address monospace" href={`https://debank.com/profile/${account.address}`} target="_blank" rel="noopener noreferrer" title={checksumAddress(account.address)}>{checksumAddress(account.address).slice(0, 10)}…{checksumAddress(account.address).slice(-6)}<span>DeBank ↗</span></a><p class="account-source">{account.source === 'debank' ? 'DeBank browser sync' : 'Manual confirmation'}<br /><small>Last observation: {dateTime(account.totalObservedAt, data.settings)}</small></p>{#if account.source === 'debank'}<div class="sync-status" aria-live="polite"><span class="status-badge" class:warning={!!sourceError || !!deferred}>{syncing === account.id ? 'Syncing…' : deferred ? 'Sync deferred' : sourceError ? sourceError.code.replaceAll('_', ' ') : refresh?.status === 'running' ? 'Refresh in progress' : lastSync ? account.detailComplete ? 'Last sync successful' : 'Partial breakdown' : 'Awaiting first sync'}</span>{#if syncing !== account.id && sourceError}<small>{syncReasons[sourceError.code] ?? `DeBank sync: ${sourceError.code.replaceAll('_', ' ')}.`}</small>{/if}<small>Last successful sync: {dateTime(lastSync?.fetchedAt, data.settings)}</small><small>Source age: {lastSync?.sourceAge ?? 'Not provided by source'}</small>{#if retryAfter}<small>Last attempt deferred until: {dateTime(retryAfter, data.settings)}</small>{/if}</div>{/if}{#if account.stale}<p class="notice warning">The displayed value is stale. Check the latest source status.</p>{/if}{#if account.valuationMode === 'account_total' && !account.detailComplete}<p class="muted">Breakdown is incomplete. The remainder is Unallocated.</p>{/if}{/if}
  {#if confirming === account.id}<div class="notice warning"><p>{account.archived ? 'Restore this account to the current portfolio?' : 'Archive this account? It will leave the current portfolio; saved history stays available.'}</p><div class="inline-actions"><button class="button secondary small" onclick={() => confirming = null}>Cancel</button><button class="button secondary small" disabled={busy} onclick={() => run(async () => { await onarchive(account); confirming = null; })}>Confirm {account.archived ? 'restore' : 'archive'}</button></div></div>{/if}
  <div class="account-card-actions">{#if account.kind === 'evm' && !account.archived}<button class="button secondary small" disabled={busy || syncing !== null} onclick={() => account.source === 'debank' ? sync(account.id) : onedit({ ...account, totalObservedAt: new Date().toISOString(), stale: false })}>{syncing === account.id ? 'Syncing…' : account.source === 'debank' ? 'Sync DeBank' : 'Confirm value manually'}</button>{:else}<button class="button secondary small" onclick={() => onselect(account)}>View positions</button>{/if}<button class="button text small" onclick={() => confirming = account.id}>{account.archived ? 'Restore' : 'Archive'}</button></div></article>
{/each}</div>
{#if !data.accounts.length}<div class="empty-state"><span class="empty-symbol">▤</span><h3>Start with a place you hold assets</h3><p>Add an account name or a public EVM address. Bank credentials are never needed.</p><button class="button primary" onclick={() => onadd()}>Add your first account</button></div>{/if}</section>
