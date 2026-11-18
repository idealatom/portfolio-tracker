<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { page } from '$app/state';
  import { replaceState } from '$app/navigation';
  import { BITCOIN_SYNC_INTERVAL_MS, bitcoinFormatLabels } from '#lib/domain/bitcoin.ts';
  import AccountName from './AccountName.svelte';
  import RelativeTime from './RelativeTime.svelte';
  import { accountsWithSameName, canSyncWallet, checksumAddress, groupValuation, unitemizedRemainder, walletsOutsideSyncLimit } from '#lib/domain/index.ts';
  import type { Account, PortfolioData, PortfolioValuation } from '#lib/domain/types.ts';
  import { portfolio } from '#lib/client/portfolio.svelte.ts';
  import { toasts } from '#lib/client/toasts.svelte.ts';
  import { refreshProblemMessage } from '#lib/shared/refresh-errors.ts';
  import { accountLabels, compareAmounts, compareKnown, compareNames, dateTime, estimateMoney, knownTime } from './display';
  let { data, valuation, busy, refreshRuns, onadd, onedit, onselect, onarchive, ondelete, onsyncchange, onrefresh }: { data: PortfolioData; valuation: PortfolioValuation; busy: boolean; refreshRuns: typeof portfolio.refreshRuns; onadd: (kind?: Account['kind']) => void; onedit: (account: Account) => void; onselect: (account: Account) => void; onarchive: (account: Account) => Promise<void>; ondelete: (account: Account) => Promise<void>; onsyncchange: (account: Account) => Promise<void>; onrefresh: (id: string) => Promise<void> } = $props();
  let archived = $state(false);
  let confirming = $state<{ id: string; action: 'archive' | 'delete' } | null>(null);
  let syncing = $state<string | null>(null);
  let expanded = $state<string[]>([]);
  // A link from Overview opens that account's details. The sort rewrites the address by shallow routing, which leaves page.url as it was.
  $effect(() => {
    const linked = page.url.searchParams.get('review');
    if (!linked) return;
    expanded = [linked];
    void tick().then(() => document.getElementById(`account-details-${linked}`)?.scrollIntoView({ block: 'nearest' }));
  });
  let refresh = $derived(refreshRuns[0]);
  let accountValues = $derived(groupValuation(valuation, 'account'));
  /** Every column but the actions sorts: names and types A to Z first, value and update time largest and newest first. */
  const sortLabels = { name: 'Name', type: 'Type', value: 'Value (USD)', updated: 'Updated' };
  type SortColumn = keyof typeof sortLabels;
  const sortColumns = Object.keys(sortLabels) as SortColumn[];
  const isSortColumn = (value: unknown): value is SortColumn => typeof value === 'string' && Object.hasOwn(sortLabels, value);
  const startsDescending = (column: SortColumn) => column === 'value' || column === 'updated';
  let sortColumn = $state<SortColumn>('name');
  let descending = $state(false);
  let viewKey = $state('');
  let viewPath = '';
  let accounts = $derived(data.accounts.filter((account) => archived || !account.archived).map((account) => {
    const value = accountValues.find((item) => item.key === account.id);
    const positions = data.positions.filter((position) => position.accountId === account.id && !position.closed);
    const observations = data.observations.filter((item) => item.accountId === account.id).sort((a, b) => Date.parse(b.fetchedAt) - Date.parse(a.fetchedAt));
    // A DeBank sync records the wallet as a whole; a Bitcoin sync records each address it scanned.
    const lastSync = account.source === 'manual' ? undefined : observations.find((item) => item.source === account.source && (account.source !== 'debank' || !item.positionId));
    // A wallet with nothing left in it was still observed at its last sync.
    const updated = account.valuationMode === 'account_total' ? observations.find((item) => item.source === account.source && !item.positionId)?.observedAt ?? account.totalObservedAt
      : positions.map((position) => position.observedAt).sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? lastSync?.observedAt;
    const shownValue = account.archived || ((account.source === 'bitcoin' || account.source === 'binance') && value?.missingCount)
      ? null : value?.valueUsd ?? (account.source === 'binance' && account.totalObservedAt ? '0' : null);
    return { account, value, shownValue, positions, lastSync, updated };
  }).sort((a, b) => {
    // Unvalued accounts, archived ones (shown as "Archived") and accounts never observed stay last either way.
    const order = sortColumn === 'name' ? compareNames(a.account.name, b.account.name) * (descending ? -1 : 1)
      : sortColumn === 'type' ? compareNames(accountLabels[a.account.kind], accountLabels[b.account.kind]) * (descending ? -1 : 1)
      : sortColumn === 'value' ? compareAmounts(a.shownValue, b.shownValue, descending)
      : compareKnown(knownTime(a.updated), knownTime(b.updated), (left, right) => left - right, descending);
    return order || compareNames(a.account.name, b.account.name) || a.account.id.localeCompare(b.account.id);
  }));
  function sortBy(column: SortColumn) {
    descending = sortColumn === column ? !descending : startsDescending(column);
    sortColumn = column;
  }
  const ariaSort = (column: SortColumn) => sortColumn === column ? descending ? 'descending' : 'ascending' : 'none';

  // The sort stays for the browser session, as on the Assets page; a link with a sort in the address wins.
  onMount(() => {
    const key = `portfolio-account-view:${portfolio.profile?.id}`;
    try {
      const saved = JSON.parse(sessionStorage.getItem(key) ?? '{}');
      if (isSortColumn(saved.sortColumn) && typeof saved.descending === 'boolean') ({ sortColumn, descending } = saved);
    } catch {}
    const linked = new URLSearchParams(window.location.search);
    if (linked.has('sort') || linked.has('order')) {
      const sort = linked.get('sort'), order = linked.get('order');
      sortColumn = isSortColumn(sort) ? sort : 'name';
      descending = order === 'desc' || (order !== 'asc' && startsDescending(sortColumn));
    }
    viewPath = window.location.pathname;
    viewKey = key;
  });
  $effect(() => {
    const view = { sortColumn, descending };
    if (viewKey) { try { sessionStorage.setItem(viewKey, JSON.stringify(view)); } catch {} }
  });
  /** The address carries a sort other than names A to Z, and the order only when it is not the column's usual one. */
  $effect(() => {
    const column = sortColumn, reversed = descending !== startsDescending(sortColumn);
    // Other query parameters stay; nothing is written once the page is leaving for another section.
    if (!viewKey || window.location.pathname !== viewPath) return;
    const params = new URLSearchParams(window.location.search);
    params.delete('sort');
    params.delete('order');
    if (column !== 'name') params.set('sort', column);
    if (reversed) params.set('order', descending ? 'desc' : 'asc');
    const query = params.toString();
    const next = `${window.location.pathname}${query ? `?${query}` : ''}`;
    if (next !== `${window.location.pathname}${window.location.search}`) replaceState(next, page.state);
  });
  let outsideSyncLimit = $derived(walletsOutsideSyncLimit(data.accounts, portfolio.debank?.walletLimit ?? null));
  let syncingCount = $derived(data.accounts.filter(canSyncWallet).length - outsideSyncLimit.size);
  let hasDeBank = $derived(data.accounts.some((account) => account.source === 'debank'));
  let archivedCount = $derived(data.accounts.filter((account) => account.archived).length);
  async function run(action: () => Promise<void>) { try { await action(); } catch (cause) { toasts.error(cause instanceof Error ? cause.message : 'The action could not be completed.', { title: 'Something needs attention' }); } }
  async function sync(id: string) { syncing = id; await run(() => onrefresh(id)); syncing = null; }
</script>

{#snippet sortHeading(column: SortColumn)}
  <button class="table-sort" aria-pressed={sortColumn === column} title={sortColumn === column ? `Sorted ${descending ? 'descending' : 'ascending'}. Activate to reverse order.` : startsDescending(column) ? 'Sort descending.' : 'Sort A to Z.'} onclick={() => sortBy(column)}>{sortLabels[column]}{#if sortColumn === column} <span aria-hidden="true">{descending ? '↓' : '↑'}</span>{/if}</button>
{/snippet}

<section aria-label="Accounts">
  <div class="accounts-toolbar">
    <div class="account-filters">
      <label class="check-label"><input type="checkbox" bind:checked={archived} />Show archived accounts{archivedCount ? ` (${archivedCount})` : ''}</label>
      {#if hasDeBank}<small aria-live="polite">{!portfolio.debank ? 'DeBank sync is not set up on this server' : portfolio.debank.walletLimit === null ? `${syncingCount} ${syncingCount === 1 ? 'wallet syncs' : 'wallets sync'} with DeBank` : `${syncingCount} of ${portfolio.debank.walletLimit} DeBank sync slots in use`}{outsideSyncLimit.size ? ` · ${outsideSyncLimit.size} deferred` : ''}</small>{/if}
    </div>
    <div class="inline-actions account-add-actions">
      <button class="button secondary" onclick={() => onadd('bitcoin')}>Add Bitcoin wallet</button>
      <button class="button primary" onclick={() => onadd()}>+ Add account</button>
    </div>
  </div>
  {#if accounts.length}
    <div class="accounts-list">
      <div class="mobile-list-heading mobile-account-sort" role="group" aria-label="Sort accounts">{#each sortColumns as column}{@render sortHeading(column)}{/each}</div>
      <table aria-label="Accounts" class="accounts-table">
        <thead><tr><th scope="col" aria-sort={ariaSort('name')}>{@render sortHeading('name')}</th><th scope="col" aria-sort={ariaSort('type')}>{@render sortHeading('type')}</th><th scope="col" class="value-cell" aria-sort={ariaSort('value')}>{@render sortHeading('value')}</th><th scope="col" aria-sort={ariaSort('updated')}>{@render sortHeading('updated')}</th><th scope="col" class="actions-cell">Actions</th></tr></thead>
        {#each accounts as { account, value, shownValue, positions, lastSync, updated } (account.id)}
          {@const currentError = refresh?.errors?.find((error) => error.accountId === account.id)}
          {@const lastError = currentError ?? refresh?.accountErrors?.find((error) => error.accountId === account.id)}
          {@const sourceError = lastError?.code === 'wallet_limit' ? undefined : lastError}
          {@const withoutSlot = outsideSyncLimit.has(account.id)}
          {@const deferred = withoutSlot || (refresh?.status === 'deferred' && ((currentError && currentError.code !== 'wallet_limit') || !refresh.errors?.length))}
          {@const retryAfter = withoutSlot ? null : deferred && !currentError ? refresh?.nextAvailableAt : sourceError?.retryAfter}
          {@const unitemized = unitemizedRemainder(valuation, account.id)}
          {@const syncEnabled = canSyncWallet(account)}
          {@const syncsBalances = syncEnabled || ((account.source === 'bitcoin' || account.source === 'binance') && !account.archived && !account.syncPaused)}
          {@const syncProvider = account.source === 'bitcoin' ? 'Bitcoin' : account.source === 'binance' ? 'Binance' : 'DeBank'}
          {@const sameNames = accountsWithSameName(account, data.accounts)}
          {@const syncStatus = account.archived ? 'Archived' : account.syncPaused ? 'Sync paused' : syncing === account.id ? 'Syncing…' : deferred ? 'Sync deferred' : sourceError ? sourceError.code.replaceAll('_', ' ') : refresh?.status === 'running' ? 'Refresh in progress' : lastSync ? unitemized ? 'Partial breakdown' : 'Last sync successful' : 'Awaiting first sync'}
          {@const detailsOpen = expanded.includes(account.id)}
          <tbody class:archived={account.archived}>
            <tr class="account-row">
              <td class="name-cell"><button class="account-name-button" onclick={() => onselect(account)}><AccountName {account} /></button></td>
              <td class="type-cell">{accountLabels[account.kind]}
                {#if sameNames.length}<small class="account-warning">Possible duplicate name</small>{/if}
                {#if withoutSlot}<small class="account-warning">DeBank sync deferred</small>
                {:else if syncEnabled}<small class="sync-enabled">DeBank sync on</small>
                {:else if account.syncPaused && !account.archived}<small class="account-warning">{syncProvider} sync paused</small>
                {:else if account.source === 'binance' && syncsBalances}<small class="sync-enabled">Binance sync on</small>{/if}
              </td>
              <td class="value-cell">
                <strong>{account.archived ? 'Archived' : estimateMoney(shownValue, value)}</strong>
                {#if value?.missingCount}<small class="account-warning">{value.missingCount} unvalued</small>{/if}
                {#if account.stale || (account.kind === 'bitcoin' && !!account.totalObservedAt && Date.now() - Date.parse(account.totalObservedAt) > BITCOIN_SYNC_INTERVAL_MS)}<small class="account-warning">Stale value</small>{/if}
                {#if syncsBalances && !withoutSlot && (syncing === account.id || deferred || sourceError || refresh?.status === 'running' || !lastSync || unitemized)}<small class="account-warning" role="status">{syncStatus}</small>
                {:else if !account.archived && unitemized}<small class="account-warning">Partial breakdown</small>{/if}
              </td>
              <td class="updated-cell">{#if updated}<RelativeTime value={updated} settings={data.settings} />{:else}<span class="muted">Not available</span>{/if}</td>
              <td class="actions-cell"><div class="inline-actions">
                <button class="button text small" aria-label={`Edit ${account.name}`} onclick={() => onedit(account)}>Edit</button>
                <button class="button text small" aria-label={`Details for ${account.name}`} aria-expanded={detailsOpen} aria-controls={`account-details-${account.id}`} onclick={() => expanded = detailsOpen ? expanded.filter((id) => id !== account.id) : [...expanded, account.id]}>Details <span aria-hidden="true">{detailsOpen ? '−' : '+'}</span></button>
              </div></td>
            </tr>
            {#if detailsOpen}
              <tr class="account-details-row" id={`account-details-${account.id}`}><td colspan="5">
                <div class="account-details">
                  <div class="account-metadata">
                    <p>{positions.length} active positions · {account.valuationMode === 'account_total' ? 'Single net valuation' : 'Individual positions'}</p>
                    {#if account.kind === 'evm' && account.address}
                      <a class="wallet-address monospace" href={`https://debank.com/profile/${account.address}`} target="_blank" rel="noopener noreferrer" title={checksumAddress(account.address)}>{checksumAddress(account.address)}<span>DeBank ↗</span></a>
                      <p>{account.source === 'debank' ? 'DeBank browser sync' : 'Manual confirmation'}</p>
                      {#if account.syncPaused && !account.archived}<p>Last recorded balances stay in the portfolio. Market prices can still update.</p>{/if}
                    {/if}
                    {#if sameNames.length}<p>Same name as {sameNames.map(item => `“${item.name}”${item.archived ? ' (archived)' : ''}`).join(', ')}. Compare the account details before deleting anything.</p>{/if}
                    <p>Last observation: {dateTime(updated, data.settings)}</p>
                    {#if account.source === 'binance'}<p>Binance · Spot, Funding, Simple Earn</p>{/if}
                    {#if account.source === 'bitcoin'}
                      <p>Confirmed BTC on Bitcoin mainnet · scans receive and change addresses</p>
                      {#if account.bitcoinScanMode === 'auto' && lastSync}
                        <p>{lastSync.bitcoinFormats?.length ? `Activity found: ${lastSync.bitcoinFormats.map(format => bitcoinFormatLabels[format]).join(', ')}` : 'No confirmed activity found within the scan gap'}</p>
                      {:else if account.bitcoinScanMode && account.bitcoinScanMode !== 'auto'}
                        <p>{bitcoinFormatLabels[account.bitcoinScanMode]}</p>
                      {/if}
                    {/if}
                    {#if account.source !== 'manual'}
                      <div class="sync-status" aria-live="polite">
                        <span class="status-badge" class:warning={syncsBalances && (!!sourceError || !!deferred)}>{syncStatus}</span>
                        {#if withoutSlot}<small>{refreshProblemMessage({ source: 'debank', code: 'wallet_limit' })}</small>
                        {:else if syncsBalances && syncing !== account.id && sourceError}<small>{refreshProblemMessage({ source: account.source, code: sourceError.code })}</small>{/if}
                        <small>Last successful sync: {dateTime(lastSync?.fetchedAt, data.settings)}</small>
                        {#if lastSync?.sourceAge}<small>Source age: {lastSync.sourceAge}</small>{/if}
                        {#if syncsBalances && retryAfter}<small>Last attempt deferred until: {dateTime(retryAfter, data.settings)}</small>{/if}
                      </div>
                    {/if}
                    {#if unitemized}<p>{estimateMoney(unitemized.valueUsd, unitemized)} of the account total is not broken down into positions.</p>{/if}
                  </div>
                  <div class="inline-actions account-detail-actions">
                    <button class="button secondary small" onclick={() => onselect(account)}>View positions</button>
                    {#if syncsBalances}<button class="button secondary small" disabled={busy || syncing !== null || withoutSlot} onclick={() => sync(account.id)}>{syncing === account.id ? 'Syncing…' : `Sync ${syncProvider}`}</button>
                    {:else if account.kind === 'evm' && account.source === 'manual' && !account.archived}<button class="button secondary small" disabled={busy} onclick={() => onedit({ ...account, totalObservedAt: new Date().toISOString(), stale: false })}>Confirm value manually</button>{/if}
                    {#if (account.source === 'debank' || account.source === 'binance') && !account.archived}<button class="button secondary small" disabled={busy} onclick={() => run(() => onsyncchange(account))}>{account.syncPaused ? 'Resume sync' : 'Pause sync'}</button>{/if}
                    <button class="button text small" onclick={() => confirming = { id: account.id, action: 'archive' }}>{account.archived ? 'Restore' : 'Archive'}</button>
                    <button class="button danger-text small" onclick={() => confirming = { id: account.id, action: 'delete' }}>Delete</button>
                  </div>
                </div>
                {#if confirming?.id === account.id && confirming.action === 'archive'}<div class="notice warning"><p>{account.archived ? 'Restore this account to the current portfolio?' : 'Archive this account? It will leave the current portfolio; saved history stays available. Use “Show archived accounts” to restore or delete it.'}</p><div class="inline-actions"><button class="button secondary small" onclick={() => confirming = null}>Cancel</button><button class="button secondary small" disabled={busy} onclick={() => run(async () => { await onarchive(account); confirming = null; })}>Confirm {account.archived ? 'restore' : 'archive'}</button></div></div>
                {:else if confirming?.id === account.id}
                  {@const owned = data.positions.filter((position) => position.accountId === account.id).length}
                  <div class="notice warning"><p>Delete <strong>{account.name}</strong> for good? {owned ? `Its ${owned === 1 ? 'position' : `${owned} positions`} and recorded balances are deleted too.` : 'It has no positions. Any recorded balances are deleted too.'} Past totals in history keep its value. This cannot be undone{account.archived ? '' : '; archive it instead to keep it restorable'}.</p><div class="inline-actions"><button class="button secondary small" onclick={() => confirming = null}>Cancel</button><button class="button danger small" disabled={busy} onclick={() => run(async () => { await ondelete(account); confirming = null; })}>Delete account</button></div></div>{/if}
              </td></tr>
            {/if}
          </tbody>
        {/each}
      </table>
    </div>
  {:else}
    <div class="empty-state"><h3>{data.accounts.length ? 'No active accounts' : 'No accounts yet'}</h3></div>
  {/if}
</section>

<style>
  .mobile-account-sort { display: none; }
  .accounts-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 16px; }
  .account-filters { display: grid; gap: 6px; color: var(--muted); }
  .account-filters .check-label { font-size: 11px; }
  .accounts-list { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); overflow: hidden; }
  .accounts-table { table-layout: fixed; }
  th:first-child { width: 29%; }
  th:nth-child(2) { width: 13%; }
  th:nth-child(3) { width: 19%; }
  th:nth-child(4) { width: 17%; }
  td { padding-block: 8px; }
  .archived .account-row { color: var(--muted); }
  .account-name-button { display: flex; align-items: center; min-height: 44px; width: 100%; padding: 0; border: 0; background: transparent; text-align: left; color: inherit; font-size: 13px; font-weight: 550; }
  .account-name-button :global(.account-name) { min-width: 0; }
  .account-name-button :global(.account-name > span:last-child) { overflow-wrap: anywhere; }
  .type-cell, .updated-cell { color: var(--muted); }
  .value-cell { text-align: right; }
  .value-cell strong { display: block; overflow-wrap: anywhere; font-size: 13px; font-weight: 550; }
  .sync-enabled { display: block; font-size: 10px; margin-top: 3px; }
  .account-warning { display: block; color: var(--warning); font-size: 10px; margin-top: 3px; }
  .actions-cell { text-align: right; }
  .actions-cell .inline-actions { gap: 0; justify-content: flex-end; flex-wrap: nowrap; }
  .actions-cell .button { padding-inline: 8px; }
  .account-details-row > td { padding: 16px; background: var(--surface-subtle); }
  .account-details { display: flex; justify-content: space-between; gap: 24px; }
  .account-metadata { min-width: 0; color: var(--muted); }
  .account-metadata p { margin: 0 0 8px; }
  .wallet-address { display: flex; flex-wrap: wrap; gap: 8px; margin: 0 0 8px; overflow-wrap: anywhere; font-size: 11px; }
  .sync-status { margin: 8px 0; }
  .account-detail-actions { align-content: flex-start; align-items: flex-start; justify-content: flex-end; flex-shrink: 0; }
  @media (max-width: 1100px) {
    .accounts-table th, .accounts-table td { padding-inline: 10px; }
    .account-details { flex-direction: column; gap: 12px; }
    .account-detail-actions { justify-content: flex-start; }
  }
  @media (max-width: 700px) {
    .mobile-account-sort { display: flex; }
    .accounts-toolbar { gap: 10px; flex-wrap: wrap; }
    .account-add-actions { flex-wrap: wrap; }
    .accounts-toolbar .check-label { max-width: 150px; }
    .accounts-table, tbody { display: block; }
    thead { display: none; }
    .account-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); grid-template-areas: 'name value' 'type updated' 'actions actions'; padding: 8px 12px; border-bottom: 1px solid var(--line); column-gap: 12px; }
    .account-row td { display: block; min-width: 0; border: 0; padding: 0; }
    .name-cell { grid-area: name; }
    .type-cell { grid-area: type; }
    .value-cell { grid-area: value; align-self: center; }
    .updated-cell { grid-area: updated; text-align: right; }
    .actions-cell { grid-area: actions; margin-top: 4px; }
    .account-name-button { font-size: 12px; }
    .account-details-row, .account-details-row > td { display: block; }
    .account-details-row > td { padding: 14px 12px; }
    .account-detail-actions { gap: 6px; }
  }
</style>
