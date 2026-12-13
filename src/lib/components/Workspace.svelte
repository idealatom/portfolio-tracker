<script lang="ts">
  import { hint } from './hint';
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { portfolio } from '#lib/client/portfolio.svelte.ts';
  import { toasts } from '#lib/client/toasts.svelte.ts';
  import type { Account, Position } from '#lib/domain/types.ts';
  import ActionIcon from './ActionIcon.svelte';
  import Modal from './Modal.svelte';
  import Assets from './Assets.svelte';
  import AssetDetails from './AssetDetails.svelte';
  import AssetIcon from './AssetIcon.svelte';
  import Accounts from './Accounts.svelte';
  import AccountActions from './AccountActions.svelte';
  import AccountDetails from './AccountDetails.svelte';
  import { describeAccounts } from './account-rows.ts';
  import Overview from './Overview.svelte';
  import SignIn from './SignIn.svelte';
  import ThemeSwitch from './ThemeSwitch.svelte';
  import AccountIcon from './AccountIcon.svelte';
  import RelativeTime from './RelativeTime.svelte';
  import { knownTime, positionName } from './display';
  let { section = 'overview' }: { section?: string } = $props();
  const navigation = [
    { id: 'overview', label: 'Overview', href: '/', icon: 'M3 3h7v18H3zM14 3h7v8h-7zM14 15h7v6h-7z' },
    { id: 'assets', label: 'Assets', href: '/assets', icon: 'M4 21V11h4v10M10 21V3h4v18M16 21V7h4v14' },
    { id: 'accounts', label: 'Accounts', href: '/accounts', icon: 'M3 7h18v14H3zM3 7l9-4 9 4M7 11v6M12 11v6M17 11v6' },
    { id: 'settings', label: 'Settings', href: '/settings', icon: 'M4 7h16M4 17h16M8 4v6M16 14v6' }
  ];
  let modal = $state<'account' | 'asset' | 'detail' | 'account_detail' | null>(null);
  let formDirty = $state(false);
  let editingAccount = $state<Account | undefined>();
  let newAccountKind = $state<Account['kind']>('bank');
  let selectedAssetClass = $state<string | undefined>();
  let initialAssetType = $state<string | undefined>();
  let editingPosition = $state<Position | undefined>();
  let selectedAccount = $state<Account | undefined>();
  let selectedPosition = $state<Position | undefined>();
  let offline = $derived(!portfolio.online);
  let active = $derived(navigation.find((item) => item.id === section) ?? navigation[0]);
  let currentPosition = $derived(portfolio.data?.positions.find((position) => position.id === selectedPosition?.id));
  let currentAccount = $derived(portfolio.data?.accounts.find((account) => account.id === selectedAccount?.id));
  /** The account a delete confirmation asks about; it opens over the list or over the account's card. */
  let deletingAccount = $state<Account | undefined>();
  let deletingOwned = $derived(deletingAccount ? portfolio.data?.positions.filter((position) => position.accountId === deletingAccount!.id).length ?? 0 : 0);
  let syncingAccount = $state<string | null>(null);
  // The list and the open card describe accounts the same way, from one pass.
  let accountRows = $derived(portfolio.data && portfolio.valuation ? describeAccounts(portfolio.data, portfolio.valuation, { refresh: portfolio.lastRefresh, walletLimit: portfolio.debank?.walletLimit ?? null, syncing: syncingAccount }) : []);
  let currentAccountRow = $derived(accountRows.find((row) => row.account.id === currentAccount?.id));
  /** Nothing held now or ever: the overview offers a first account or asset instead of a chart. */
  let starting = $derived(portfolio.valuation?.totalCount === 0 && !portfolio.history.holdings);
  let lastPriceUpdate = $derived.by(() => {
    let latest = -Infinity;
    for (const quote of portfolio.data?.quotes ?? []) {
      if (quote.kind === 'fx') continue;
      const fetchedAt = knownTime(quote.fetchedAt);
      if (fetchedAt !== null) latest = Math.max(latest, fetchedAt);
    }
    return Number.isFinite(latest) ? new Date(latest).toISOString() : null;
  });

  // Signing out closes whatever was open.
  $effect(() => {
    if (portfolio.signedIn) return;
    modal = null; editingAccount = undefined; editingPosition = undefined; selectedAccount = undefined; selectedPosition = undefined;
  });

  // History now lives on the overview chart; old links still land there.
  $effect(() => { if (section === 'history') void goto('/', { replaceState: true }); });

  onMount(() => { void portfolio.init({ chart: section === 'overview' }); });

  function addAccount(kind: Account['kind'] = 'bank') { editingAccount = undefined; newAccountKind = kind; selectedAccount = undefined; selectedPosition = undefined; modal = 'account'; }
  function editAccount(account: Account | undefined) { editingAccount = account; modal = 'account'; }
  function addAsset() {
    if (!portfolio.data?.accounts.some((account) => !account.archived && account.source === 'manual')) {
      toasts.info('Add a manual account before adding your first asset.');
      addAccount();
      return;
    }
    initialAssetType = active.id === 'assets' && modal !== 'account_detail' ? selectedAssetClass : undefined;
    if (modal !== 'account_detail') selectedAccount = undefined;
    editingPosition = undefined;
    modal = 'asset';
  }
  function showPosition(position: Position) { selectedPosition = position; modal = 'detail'; }
  function showAccount(account: Account) { selectedAccount = account; modal = 'account_detail'; }
  function closeAccount() { modal = null; selectedAccount = undefined; }
  // Editing from an account's card returns to it; editing from the list returns to the list.
  function closeAccountForm() { modal = currentAccount ? 'account_detail' : null; }
  async function archiveAccount(account: Account) {
    if (account.archived) { await mutate('save_account', { account: { ...account, archived: false } }); toasts.success('Account restored.'); return; }
    await mutate('archive_account', { id: account.id, version: account.version });
    // Archiving is reversible, so it needs no confirmation: the notice offers the way back.
    toasts.success('Account archived. Its history stays.', { duration: 10_000, action: { label: 'Undo', run: () => run(async () => {
      const archived = portfolio.data?.accounts.find((item) => item.id === account.id);
      if (archived?.archived) { await mutate('save_account', { account: { ...archived, archived: false } }); toasts.success('Account restored.'); }
    }) } });
  }
  async function syncAccount(account: Account) {
    syncingAccount = account.id;
    try { if (!await portfolio.refresh(account.id)) throw new Error(portfolio.error); } finally { syncingAccount = null; }
  }
  async function confirmAccountPositions(account: Account) {
    if (await portfolio.mutate('confirm_account_positions', { accountId: account.id })) toasts.success('Balances confirmed.');
    else toasts.error(portfolio.error || 'The balances could not be confirmed.');
  }
  async function deleteAccount(account: Account) {
    await mutate('delete_account', { id: account.id, version: account.version });
    deletingAccount = undefined;
    toasts.success('Account deleted.');
    if (selectedAccount?.id === account.id) closeAccount();
  }
  // Leaving an asset returns to the account it was opened from; canceling an edit returns to the asset.
  function closePosition() { selectedPosition = undefined; modal = currentAccount ? 'account_detail' : null; }
  function cancelAsset() { modal = editingPosition ? 'detail' : currentAccount ? 'account_detail' : null; }
  async function run(action: () => Promise<unknown>) {
    try {
      const result = await action();
      if (result === false) throw new Error(portfolio.error || 'The action could not be completed.');
    } catch (cause) {
      toasts.error(cause instanceof Error ? cause.message : 'The action could not be completed.', { title: 'Something needs attention', action: { label: 'Try again', run: () => run(action) } });
    }
  }
  async function mutate(action: string, payload: Record<string, unknown>) {
    if (!await portfolio.mutate(action, payload)) throw new Error(portfolio.error || 'The change could not be saved.');
  }
  async function done(action: string, payload: Record<string, unknown>, notice: string, next = () => { modal = null; }) { await mutate(action, payload); next(); toasts.success(notice); }
  const loadHistory = (from: string, to: string, details: boolean) => portfolio.loadHistory(from, to, details);
</script>

<svelte:head><title>{active.label} · Portfolio</title><meta name="description" content="A private overview of your accounts, assets and portfolio history." /></svelte:head>
<a class="skip-link" href="#main-content">Skip to content</a>
{#if portfolio.loading && !portfolio.data}
  <main id="main-content" class="loading-screen" aria-busy="true"><div class="brand dark"><span class="brand-mark">P</span>portfolio<span class="brand-dot">.</span></div><div class="skeleton wide-skeleton"></div><div class="skeleton"></div><p>Loading your saved portfolio…</p></main>
{:else if !portfolio.signedIn}
  <SignIn />
{:else}
  <div class="app-shell">
    <aside class="sidebar">
      <a class="brand" href="/"><span class="brand-mark">P</span>portfolio<span class="brand-dot">.</span></a>
      <nav aria-label="Main navigation">
        {#each navigation as item}<a href={item.href} class:active={active.id === item.id} aria-current={active.id === item.id ? 'page' : undefined}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={item.icon} /></svg><span>{item.label}</span></a>{/each}
      </nav>
      <div class="sidebar-bottom">
        <ThemeSwitch />
        <a class="profile-link" href="/settings"><span class="avatar">P</span><span>My portfolio<small>{portfolio.demo ? 'Demo mode' : 'Settings'}</small></span><span aria-hidden="true">↗</span></a>
      </div>
    </aside>
    <div class="workspace">
      <main id="main-content" class="main-content">
        <div class="page-heading" class:overview-heading={active.id === 'overview'}>
          <h1>{active.label}</h1>
          {#if active.id === 'overview' && !starting}
            <div class="inline-actions">
              <div class="price-refresh">
                <button class="button secondary refresh-prices" aria-busy={portfolio.busy} disabled={portfolio.busy || offline} onclick={() => run(() => portfolio.refresh())} {@attach hint('Refresh market prices and exchange rates')}><span class="refresh-icon" class:rotating={portfolio.busy} aria-hidden="true"><ActionIcon name="sync" /></span>{portfolio.busy ? 'Refreshing…' : 'Refresh prices'}</button>
                <small class="price-updated">{#if lastPriceUpdate && portfolio.data}Updated · <RelativeTime value={lastPriceUpdate} settings={portfolio.data.settings} />{:else}No price updates yet{/if}</small>
              </div>
              <button class="button primary" onclick={addAsset}><ActionIcon name="add" />Add asset</button>
            </div>
          {:else if active.id === 'assets'}
            <div class="inline-actions"><button class="button primary" onclick={addAsset}><ActionIcon name="add" />Add asset</button></div>
          {/if}
        </div>
        {#if portfolio.demo}<div class="demo-banner"><strong>Demo workspace</strong> Changes stay in this browser. Run the server with a database to keep a portfolio.</div>{/if}

        {#if portfolio.data && portfolio.valuation}
          {#if active.id === 'overview'}
            <Overview data={portfolio.data} valuation={portfolio.valuation} {starting} onselect={showPosition} onaddasset={addAsset} onaddaccount={() => addAccount()} oneditaccount={editAccount} onopenaccount={showAccount} onrange={loadHistory} onrefresh={() => run(() => portfolio.refresh())} refreshDisabled={portfolio.busy || offline} />

          {:else if active.id === 'assets'}
            <Assets data={portfolio.data} valuation={portfolio.valuation} onselect={showPosition} onadd={addAsset} onaccount={showAccount} onclasschange={(type) => selectedAssetClass = type} />
          {:else if active.id === 'accounts'}
            <Accounts data={portfolio.data} valuation={portfolio.valuation} rows={accountRows} busy={portfolio.busy || offline} syncing={syncingAccount}
              onadd={() => addAccount()} onselect={showAccount} onedit={editAccount}
              onsync={(account) => run(() => syncAccount(account))}
              onarchive={(account) => run(() => archiveAccount(account))}
              ondelete={(account) => deletingAccount = account} />
          {:else}
            {#await import('./Settings.svelte')}
              <p class="muted" role="status">Loading…</p>
            {:then { default: Settings }}
              <Settings />
            {:catch}
              <p class="form-error" role="alert">Could not load settings. Reload the page and try again.</p>
            {/await}
          {/if}
        {:else}
          <div class="empty-state"><h2>Your portfolio could not be loaded</h2><p>{portfolio.error || 'The server did not answer.'}</p><button class="button secondary" onclick={() => portfolio.load()}>Try again</button></div>
        {/if}
      </main>
    </div>
  </div>
{/if}

{#if portfolio.data && portfolio.valuation}
  {#if modal === 'account'}
    <Modal title={editingAccount ? 'Edit account' : 'Add account'} dirty={formDirty} onclose={closeAccountForm}>
      {#snippet children(close)}
        {#await import('./AccountForm.svelte')}
          <p class="muted" role="status">Loading…</p>
        {:then { default: AccountForm }}
          <AccountForm account={editingAccount} initialKind={newAccountKind} data={portfolio.data!} ownerId={portfolio.profile!.id} busy={portfolio.busy} {offline} onsave={(account, credentials) => done('save_account', { account, ...credentials }, 'Account saved.', closeAccountForm)} oncancel={close} bind:dirty={formDirty} />
        {:catch}
          <p class="form-error" role="alert">Could not load the form. Reload the page and try again.</p>
        {/await}
      {/snippet}
    </Modal>
  {:else if modal === 'asset'}
    <Modal title={editingPosition ? 'Edit asset' : 'Add asset'} dirty={formDirty} onclose={cancelAsset}>
      {#snippet children(close)}
        {#await import('./AssetForm.svelte')}
          <p class="muted" role="status">Loading…</p>
        {:then { default: AssetForm }}
          <AssetForm initialType={initialAssetType} position={editingPosition} accountId={selectedAccount?.id} data={portfolio.data!} ownerId={portfolio.profile!.id} busy={portfolio.busy} {offline} onsave={(position) => done('save_position', { position }, 'Asset saved.', closePosition)} oncancel={close} bind:dirty={formDirty} />
        {:catch}
          <p class="form-error" role="alert">Could not load the form. Reload the page and try again.</p>
        {/await}
      {/snippet}
    </Modal>
  {:else if modal === 'detail' && currentPosition}
    {@const position = currentPosition}
    {@const instrument = position.privateInstrument ?? portfolio.data.instruments.find(item => item.id === position.instrumentId)}
    <Modal title={positionName(position, instrument)} wide onclose={closePosition}>
      {#snippet icon()}<AssetIcon {position} {instrument} />{/snippet}
      <AssetDetails onrange={loadHistory} {position} data={portfolio.data} valuation={portfolio.valuation} busy={portfolio.busy || offline}
        onaccount={showAccount}
        onedit={() => { editingPosition = position; modal = 'asset'; }}
        onconfirm={() => done('confirm_position', { id: position.id, version: position.version }, 'Balance confirmed.', closePosition)}
        onclose={() => done('close_position', { id: position.id, version: position.version }, 'Position closed.', closePosition)} />
    </Modal>
  {:else if modal === 'account_detail' && currentAccount && currentAccountRow}
    {@const account = currentAccount}
    {@const canConfirmPositions = account.source === 'manual' && !account.archived && currentAccountRow.positions.some(position => position.source === 'manual')}
    <Modal title={account.name} wide onclose={closeAccount}>
      {#snippet icon()}<AccountIcon {account} />{/snippet}
      {#snippet actions()}<AccountActions row={currentAccountRow} busy={portfolio.busy || offline} syncing={syncingAccount}
        onedit={editAccount}
        onsync={(account) => run(() => syncAccount(account))}
        onarchive={(account) => run(() => archiveAccount(account))}
        ondelete={(account) => deletingAccount = account} />{/snippet}
      <AccountDetails row={currentAccountRow} data={portfolio.data} onrange={loadHistory} />
      <Assets data={portfolio.data} valuation={portfolio.valuation} onselect={showPosition} onadd={addAsset} accountId={account.id}
        onconfirmall={canConfirmPositions ? () => confirmAccountPositions(account) : undefined} />
    </Modal>
  {/if}
  <!-- Opened last, so it stacks over an account's card. -->
  {#if deletingAccount}
    {@const account = deletingAccount}
    <Modal title="Delete account?" onclose={() => deletingAccount = undefined}>
      {#snippet children(close)}
        <div class="confirm-dialog">
          <p style:margin-top="0">Delete <strong>{account.name}</strong> for good? {deletingOwned ? `Its ${deletingOwned === 1 ? 'position' : `${deletingOwned} positions`} and recorded balances are deleted too.` : 'It has no positions. Any recorded balances are deleted too.'} Past totals in history keep its value.</p>
          <p class="muted">This cannot be undone.{account.archived ? '' : ' To take it out of the portfolio and keep it restorable, archive it instead.'}</p>
          <div class="form-actions">
            {#if !account.archived}<button class="button text" style:margin-right="auto" onclick={() => { close(); void run(() => archiveAccount(account)); }}>Archive instead</button>{/if}
            <button class="button secondary" onclick={close}>Cancel</button>
            <button class="button danger" disabled={portfolio.busy || offline} onclick={() => run(() => deleteAccount(account))}>Delete account</button>
          </div>
        </div>
      {/snippet}
    </Modal>
  {/if}
{/if}
