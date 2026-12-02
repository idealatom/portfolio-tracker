<script lang="ts">
  import { hint } from './hint';
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import { replaceState } from '$app/navigation';
  import { DropdownMenu } from 'bits-ui';
  import { jurisdictionName } from '#lib/domain/jurisdictions.ts';
  import AccountName from './AccountName.svelte';
  import ActionIcon from './ActionIcon.svelte';
  import RelativeTime from './RelativeTime.svelte';
  import { canSyncWallet, walletsOutsideSyncLimit } from '#lib/domain/index.ts';
  import type { Account, PortfolioData, PortfolioValuation } from '#lib/domain/types.ts';
  import { portfolio } from '#lib/client/portfolio.svelte.ts';
  import { accountLabels, compareAmounts, compareKnown, compareNames, knownTime, listMoney } from './display';
  import { accountKey, formatShare, type AccountRow } from './account-rows.ts';
  import CopyButton from './CopyButton.svelte';
  import RollingNumber from './RollingNumber.svelte';
  let { data, valuation, rows, busy, syncing, onadd, onselect, onedit, onsync, onarchive, ondelete }: {
    data: PortfolioData; valuation: PortfolioValuation; rows: AccountRow[]; busy: boolean; syncing: string | null;
    onadd: () => void;
    /** Opens the account's card. */
    onselect: (account: Account) => void;
    onedit: (account: Account) => void; onsync: (account: Account) => void; onarchive: (account: Account) => void;
    /** Asks to confirm deleting the account. */
    ondelete: (account: Account) => void;
  } = $props();
  let archived = $state(false);
  /** Value comes before share, as in the asset list. Every column but share and actions sorts: names A to Z first, asset counts, values and balance times largest and newest first. */
  const sortLabels = { name: 'Account', assets: 'Assets', value: 'Value', share: 'Share', updated: 'Updated' };
  type SortColumn = keyof typeof sortLabels;
  const sortColumns = Object.keys(sortLabels) as SortColumn[];
  const isSortColumn = (value: unknown): value is SortColumn => typeof value === 'string' && Object.hasOwn(sortLabels, value);
  const startsDescending = (column: SortColumn) => column !== 'name';
  // Largest first: the list answers where the money is before which account is which.
  let sortColumn = $state<SortColumn>('value');
  let descending = $state(true);
  let viewKey = $state('');
  let viewPath = '';
  let shown = $derived(rows.filter((row) => archived || !row.account.archived).sort((a, b) => {
    // Unvalued accounts, archived ones and accounts never observed stay last either way.
    const order = sortColumn === 'name' ? compareNames(a.account.name, b.account.name) * (descending ? -1 : 1)
      : sortColumn === 'value' ? compareAmounts(a.shownValue, b.shownValue, descending)
      : sortColumn === 'assets' ? compareKnown(assetCount(a), assetCount(b), (left, right) => left - right, descending)
      : sortColumn === 'share' ? compareKnown(a.share, b.share, (left, right) => left - right, descending)
      : compareKnown(knownTime(a.updated), knownTime(b.updated), (left, right) => left - right, descending);
    return order || compareNames(a.account.name, b.account.name) || a.account.id.localeCompare(b.account.id);
  }));
  /** Open positions in the account; none for a net value entered by hand without a breakdown, which has no assets to count. */
  function assetCount(row: AccountRow) {
    return row.account.valuationMode === 'account_total' && row.account.source === 'manual' && !row.positions.length ? null : row.positions.length;
  }
  const assetsLabel = (count: number) => `${count} ${count === 1 ? 'asset' : 'assets'}`;
  /** Bars compare against the largest share, so small accounts still show a sliver. */
  let largestShare = $derived(Math.max(1e-9, ...shown.map((row) => row.share ?? 0)));
  let activeCount = $derived(data.accounts.filter((account) => !account.archived).length);
  let archivedCount = $derived(data.accounts.filter((account) => account.archived).length);
  let outsideSyncLimit = $derived(walletsOutsideSyncLimit(data.accounts, portfolio.debank?.walletLimit ?? null));
  let syncingCount = $derived(data.accounts.filter(canSyncWallet).length - outsideSyncLimit.size);
  let hasDeBank = $derived(data.accounts.some((account) => account.source === 'debank'));
  function sortBy(column: SortColumn) {
    descending = sortColumn === column ? !descending : startsDescending(column);
    sortColumn = column;
  }
  const ariaSort = (column: SortColumn) => sortColumn === column ? descending ? 'descending' : 'ascending' : 'none';

  onMount(() => {
    // The sort stays for the browser session, as on the Assets page; a link with a sort in the address wins.
    const key = `portfolio-account-view:${portfolio.profile?.id}`;
    try {
      const saved = JSON.parse(sessionStorage.getItem(key) ?? '{}');
      if (isSortColumn(saved.sortColumn) && typeof saved.descending === 'boolean') ({ sortColumn, descending } = saved);
    } catch {}
    const linked = new URLSearchParams(window.location.search);
    if (linked.has('sort') || linked.has('order')) {
      const sort = linked.get('sort'), order = linked.get('order');
      sortColumn = isSortColumn(sort) ? sort : 'value';
      descending = order === 'desc' || (order !== 'asc' && startsDescending(sortColumn));
    }
    // An older link to an account's sync opens its card once.
    const review = data.accounts.find((account) => account.id === page.url.searchParams.get('review'));
    if (review) onselect(review);
    viewPath = window.location.pathname;
    viewKey = key;
  });
  $effect(() => {
    const view = { sortColumn, descending };
    if (viewKey) { try { sessionStorage.setItem(viewKey, JSON.stringify(view)); } catch {} }
  });
  /** The address carries a sort other than largest value first, and the order only when it is not the column's usual one. */
  $effect(() => {
    const column = sortColumn, reversed = descending !== startsDescending(sortColumn);
    // Other query parameters stay; nothing is written once the page is leaving for another section.
    if (!viewKey || window.location.pathname !== viewPath) return;
    const params = new URLSearchParams(window.location.search);
    for (const name of ['sort', 'order', 'review']) params.delete(name);
    if (column !== 'value') params.set('sort', column);
    if (reversed) params.set('order', descending ? 'desc' : 'asc');
    const query = params.toString();
    const next = `${window.location.pathname}${query ? `?${query}` : ''}`;
    if (next !== `${window.location.pathname}${window.location.search}`) replaceState(next, page.state);
  });
  const sourceLabel = (account: Account) => account.source === 'debank' ? ' · DeBank' : account.source === 'binance' ? ' · Binance' : account.source === 'romanson' ? ' · Romanson' : '';
  /** A click anywhere on a row opens the account, except on its own controls. */
  function openRow(event: MouseEvent, account: Account) {
    if (!(event.target as HTMLElement).closest('button, a')) onselect(account);
  }
</script>

{#snippet sortHeading(column: SortColumn)}
  <button class="table-sort" aria-pressed={sortColumn === column} {@attach hint(sortColumn === column ? `Sorted ${descending ? 'descending' : 'ascending'}. Activate to reverse order.` : startsDescending(column) ? 'Sort descending.' : 'Sort A to Z.')} onclick={() => sortBy(column)}>{sortLabels[column]}{#if sortColumn === column} <span aria-hidden="true">{descending ? '↓' : '↑'}</span>{/if}</button>
{/snippet}

{#snippet balance(row: AccountRow)}
  <span class="balance-line" class:overdue={row.overdue}>
    <span class={`status-dot ${row.tone}`} aria-hidden="true"></span>
    <!-- The dot says how the balance is kept: green when a sync keeps it, grey when it is checked by hand. -->
    <span>{#if row.updated}<RelativeTime value={row.updated} settings={data.settings} />{:else}{row.syncs ? 'Awaiting first sync' : 'Not checked yet'}{/if}</span>
  </span>
  {#if row.status.label && row.status.tone !== 'ok' && !row.account.archived && !(row.status.label === 'Awaiting first sync' && !row.updated)}
    <small class="balance-note" class:warning={row.status.tone === 'warning'} role={row.status.tone === 'warning' ? 'status' : undefined}>{row.status.label}</small>
  {/if}
{/snippet}

{#snippet menu(row: AccountRow, syncDisabled: boolean)}
  {@const account = row.account}
  <DropdownMenu.Root>
    <DropdownMenu.Trigger class="icon-button row-menu-trigger" aria-label={`Actions for ${account.name}`} {@attach hint('Actions')}><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" /></svg></DropdownMenu.Trigger>
    <DropdownMenu.Portal>
      <DropdownMenu.Content class="row-menu" align="end" sideOffset={4}>
        <DropdownMenu.Item class="row-menu-item" onSelect={() => onselect(account)}><ActionIcon name="open" />Open</DropdownMenu.Item>
        <DropdownMenu.Item class="row-menu-item" onSelect={() => onedit(account)}><ActionIcon name="edit" />Edit</DropdownMenu.Item>
        {#if row.syncs}<DropdownMenu.Item class="row-menu-item" disabled={syncDisabled} onSelect={() => onsync(account)}><ActionIcon name="sync" />Sync {row.provider}</DropdownMenu.Item>{/if}
        <DropdownMenu.Separator class="row-menu-separator" />
        <DropdownMenu.Item class="row-menu-item" disabled={busy} onSelect={() => onarchive(account)}><ActionIcon name={account.archived ? 'restore' : 'archive'} />{account.archived ? 'Restore' : 'Archive'}</DropdownMenu.Item>
        <DropdownMenu.Item class="row-menu-item danger" onSelect={() => ondelete(account)}><ActionIcon name="delete" />Delete…</DropdownMenu.Item>
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>
{/snippet}

<section aria-label="Accounts">
  <div class="accounts-toolbar">
    <div class="accounts-summary">
      <p class="accounts-total"><strong><RollingNumber text={listMoney(valuation.valueUsd, valuation)} value={valuation.valueUsd} /></strong><span>{activeCount} {activeCount === 1 ? 'account' : 'accounts'}{valuation.valuedCount < valuation.totalCount ? ` · ${valuation.totalCount - valuation.valuedCount} unvalued` : ''}</span></p>
      {#if hasDeBank}<small aria-live="polite">{!portfolio.debank ? 'DeBank sync is not set up on this server' : portfolio.debank.walletLimit === null ? `${syncingCount} ${syncingCount === 1 ? 'wallet syncs' : 'wallets sync'} with DeBank` : `${syncingCount} of ${portfolio.debank.walletLimit} DeBank sync slots in use`}{outsideSyncLimit.size ? ` · ${outsideSyncLimit.size} deferred` : ''}</small>{/if}
    </div>
    <button class="button primary" onclick={() => onadd()}><ActionIcon name="add" />Add account</button>
  </div>
  {#if shown.length}
    <div class="accounts-list">
      <div class="mobile-list-heading mobile-account-sort" role="group" aria-label="Sort accounts">{#each sortColumns as column}{@render sortHeading(column)}{/each}</div>
      <table aria-label="Accounts" class="accounts-table">
        <thead><tr>
          <th scope="col" aria-sort={ariaSort('name')}>{@render sortHeading('name')}</th>
          <th scope="col" class="assets-cell" aria-sort={ariaSort('assets')}>{@render sortHeading('assets')}</th>
          <th scope="col" class="value-cell" aria-sort={ariaSort('value')}>{@render sortHeading('value')}</th>
          <th scope="col" class="share-cell" aria-sort={ariaSort('share')}>{@render sortHeading('share')}</th>
          <th scope="col" aria-sort={ariaSort('updated')}>{@render sortHeading('updated')}</th>
          <th scope="col" class="actions-cell" class:with-sync={shown.some(row => row.syncs)}><span class="sr-only">Actions</span></th>
        </tr></thead>
        <tbody>
          {#each shown as row (row.account.id)}
            {@const account = row.account}
            {@const key = accountKey(account)}
            {@const syncDisabled = busy || syncing !== null || row.withoutSlot}
            <tr class="account-row" class:archived={account.archived} onclick={(event) => openRow(event, account)}>
              <td class="name-cell">
                <button class="account-name-button" onclick={() => onselect(account)}><AccountName {account} /></button>
                <small class="account-meta">{accountLabels[account.kind]}{sourceLabel(account)}{account.jurisdiction ? ` · ${jurisdictionName(account.jurisdiction)}` : ''}{#if key}{' · '}<span class="account-key monospace" {@attach hint(key.full)}>{key.short}</span><CopyButton value={key.full} label={`Copy ${key.label.toLowerCase()} of ${account.name}`} notice={`${key.label} copied.`} size={13} />{/if}{#if assetCount(row) !== null}<span class="phone-count">{` · ${assetsLabel(assetCount(row)!)}`}</span>{/if}</small>
                {#if row.sameNames.length}<small class="account-meta warning">Possible duplicate name</small>{/if}
              </td>
              <td class="assets-cell" {@attach hint(assetCount(row) === null ? 'One net value, without a breakdown into assets' : assetsLabel(assetCount(row)!))}>{assetCount(row) ?? '—'}</td>
              <td class="value-cell"><strong><RollingNumber text={account.archived ? 'Archived' : listMoney(row.shownValue, row.value)} value={account.archived ? null : row.shownValue} /></strong></td>
              <td class="share-cell">{#if row.share !== null}<span class="share"><span class="share-bar" aria-hidden="true"><span style:width={`${Math.max(2, Math.min(100, row.share / largestShare * 100))}%`}></span></span>{formatShare(row.share)}</span>{:else}<span class="muted">—</span>{/if}</td>
              <td class="balance-cell" {@attach hint(row.status.hint)}>{@render balance(row)}</td>
              <td class="actions-cell"><div class="row-actions">
                {#if row.syncs}
                  {@const syncingRow = syncing === account.id}
                  {@const syncLabel = `Sync ${row.provider} for ${account.name}`}
                  <button class="button secondary small row-sync" aria-label={syncLabel} aria-busy={syncingRow} disabled={syncDisabled} onclick={() => onsync(account)} {@attach hint(syncLabel)}>
                    <span class="sync-icon" class:rotating={syncingRow} aria-hidden="true"><ActionIcon name="sync" size={14} /></span>Sync
                  </button>
                {/if}
                {@render menu(row, syncDisabled)}
              </div></td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {:else}
    <div class="empty-state"><h3>{data.accounts.length ? 'No active accounts' : 'No accounts yet'}</h3></div>
  {/if}
  {#if archivedCount}<label class="check-label archived-toggle"><input type="checkbox" bind:checked={archived} />Show archived accounts ({archivedCount})</label>{/if}
</section>

<style>
  .mobile-account-sort { display: none; }
  .accounts-toolbar { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; margin-bottom: 16px; }
  .accounts-summary { display: grid; gap: 4px; min-width: 0; color: var(--muted); }
  .accounts-total { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 10px; margin: 0; }
  .accounts-total strong { color: var(--ink); font-size: 24px; font-weight: 600; letter-spacing: -.4px; }
  .accounts-total span { font-size: 13px; }
  .accounts-summary small { font-size: 11px; }
  .accounts-list { container-type: inline-size; background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); overflow: hidden; }
  .accounts-table { table-layout: fixed; }
  th:first-child { width: 30%; }
  th.assets-cell { width: 9%; }
  th.share-cell { width: 17%; }
  th.value-cell { width: 15%; }
  th.actions-cell { width: 60px; }
  th.actions-cell.with-sync { width: 132px; }
  td { padding-block: 10px; }
  .account-row { cursor: pointer; }
  .account-row:hover { background: var(--row-hover); }
  .archived { color: var(--muted); }
  .account-name-button { display: flex; align-items: center; min-height: 24px; max-width: 100%; padding: 0; border: 0; background: transparent; text-align: left; color: inherit; font-size: 13px; font-weight: 550; }
  .account-name-button :global(.account-name) { min-width: 0; }
  .account-name-button :global(.account-name > span:last-child) { overflow-wrap: anywhere; }
  /* Lines under the name start where the name does, past its icon. */
  .account-meta { display: block; margin: 2px 0 0 25px; color: var(--muted); font-size: 11px; }
  .account-meta.warning { color: var(--warning); }
  .account-key { font-size: 10.5px; }
  .account-meta :global(.copy-button) { min-width: 20px; height: 20px; margin: -3px 0 -3px 2px; }
  .assets-cell { text-align: right; color: var(--muted); font-variant-numeric: tabular-nums; }
  .account-row .assets-cell { color: var(--ink); font-size: 13px; }
  .phone-count { display: none; }
  .share-cell { text-align: right; }
  .share { display: inline-flex; align-items: center; gap: 8px; justify-content: flex-end; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .share-bar { display: inline-block; width: 56px; height: 4px; border-radius: 999px; background: var(--fill); overflow: hidden; }
  .share-bar > span { display: block; height: 100%; background: var(--accent); border-radius: inherit; }
  .value-cell { text-align: right; }
  .value-cell strong { display: block; overflow-wrap: anywhere; font-size: 13px; font-weight: 550; font-variant-numeric: tabular-nums; }
  .archived .value-cell strong { font-weight: 450; }
  .balance-cell { color: var(--muted); }
  .balance-line { display: inline-flex; align-items: center; gap: 7px; }
  .balance-line.overdue { color: var(--warning); }
  .status-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--icon); opacity: .55; }
  .status-dot.ok { background: var(--success-ink); opacity: 1; }
  .status-dot.warning { background: var(--warning); opacity: 1; }
  .balance-note { display: block; margin: 2px 0 0 14px; font-size: 11px; }
  .balance-note.warning { color: var(--warning); }
  .actions-cell { padding-inline: 10px; }
  .row-actions { display: flex; justify-content: flex-end; align-items: center; gap: 6px; }
  .row-sync { min-height: 36px; padding: 6px 10px; gap: 5px; }
  .sync-icon { display: inline-flex; }
  .actions-cell :global(.row-menu-trigger) { width: 36px; min-width: 36px; height: 36px; color: var(--icon); fill: currentColor; }
  .archived-toggle { margin-top: 12px; font-size: 12px; color: var(--muted); }
  @media (max-width: 1100px) {
    .accounts-table th, .accounts-table td { padding-inline: 10px; }
    th:first-child { width: 28%; }
    th.assets-cell { width: 10%; }
    th.share-cell { width: 16%; }
    .share-bar { width: 36px; }
  }
  @media (max-width: 700px) {
    .accounts-toolbar { align-items: flex-start; flex-direction: column; gap: 12px; }
  }
  @media (hover: none) and (pointer: coarse) {
    th.actions-cell.with-sync { width: 60px; }
    .row-sync { display: none; }
  }
  @container (max-width: 670px) {
    .mobile-account-sort { display: flex; }
    .accounts-table, tbody { display: block; }
    thead { display: none; }
    .account-row { display: grid; grid-template-columns: minmax(0, 1fr) auto 36px; grid-template-areas: 'name value actions' 'balance share actions'; align-items: start; gap: 6px 12px; padding: 12px 8px 12px 14px; border-bottom: 1px solid var(--line); }
    .account-row:last-child { border-bottom: 0; }
    .account-row td { display: block; min-width: 0; border: 0; padding: 0; }
    .name-cell { grid-area: name; }
    .value-cell { grid-area: value; }
    .share-cell { grid-area: share; align-self: center; }
    /* A phone has no room for the column; the count joins the line under the name. */
    .account-row .assets-cell { display: none; }
    .phone-count { display: inline; }
    .balance-cell { grid-area: balance; font-size: 12px; }
    .actions-cell { grid-area: actions; align-self: center; }
    .row-sync { display: none; }
    .share-bar { width: 32px; }
  }
</style>
