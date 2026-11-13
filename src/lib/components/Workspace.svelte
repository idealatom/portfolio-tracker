<script lang="ts">
  import { onMount } from 'svelte';
  import { portfolio } from '#lib/client/portfolio.svelte.ts';
  import type { Account, Position } from '#lib/domain/types.ts';
  import Modal from './Modal.svelte';
  import AccountForm from './AccountForm.svelte';
  import AssetForm from './AssetForm.svelte';
  import Assets from './Assets.svelte';
  import AssetDetails from './AssetDetails.svelte';
  import AssetIcon from './AssetIcon.svelte';
  import Accounts from './Accounts.svelte';
  import Overview from './Overview.svelte';
  import Settings from './Settings.svelte';
  import SignIn from './SignIn.svelte';
  import ThemeSwitch from './ThemeSwitch.svelte';
  import HistoryChart from './HistoryChart.svelte';
  import { positionName } from './display';
  let { section = 'overview' }: { section?: string } = $props();
  const navigation = [
    { id: 'overview', label: 'Overview', href: '/', subtitle: 'Everything you hold, in one place.', icon: 'M3 3h7v18H3zM14 3h7v8h-7zM14 15h7v6h-7z' },
    { id: 'assets', label: 'Assets', href: '/assets', subtitle: 'Every holding, with its source and confirmation date.', icon: 'M4 21V11h4v10M10 21V3h4v18M16 21V7h4v14' },
    { id: 'accounts', label: 'Accounts', href: '/accounts', subtitle: 'Banks, brokers, exchanges and wallets where your assets live.', icon: 'M3 7h18v14H3zM3 7l9-4 9 4M7 11v6M12 11v6M17 11v6' },
    { id: 'history', label: 'History', href: '/history', subtitle: 'Saved observations of your portfolio over time.', icon: 'M3 12a9 9 0 1 0 3-6M3 3v6h6M12 7v5l3 2' },
    { id: 'settings', label: 'Settings', href: '/settings', subtitle: 'Preferences, backups and data sources.', icon: 'M4 7h16M4 17h16M8 4v6M16 14v6' }
  ];
  let modal = $state<'account' | 'asset' | 'detail' | 'account_detail' | null>(null);
  let formDirty = $state(false);
  let editingAccount = $state<Account | undefined>();
  let editingPosition = $state<Position | undefined>();
  let selectedAccount = $state<Account | undefined>();
  let selectedPosition = $state<Position | undefined>();
  let offline = $state(false);
  let error = $state('');
  let shownOwner: string | undefined;
  let active = $derived(navigation.find((item) => item.id === section) ?? navigation[0]);
  let currentPosition = $derived(portfolio.data?.positions.find((position) => position.id === selectedPosition?.id));
  let currentAccount = $derived(portfolio.data?.accounts.find((account) => account.id === selectedAccount?.id));
  let starting = $derived(portfolio.valuation?.totalCount === 0 && !portfolio.data?.snapshots.some(snapshot => snapshot.totalCount > 0));

  $effect(() => {
    const owner = portfolio.session?.user.id;
    if (owner === shownOwner) return;
    shownOwner = owner;
    modal = null; editingAccount = undefined; editingPosition = undefined; selectedAccount = undefined; selectedPosition = undefined;
    portfolio.notice = ''; error = '';
  });

  onMount(() => {
    const update = () => offline = !navigator.onLine;
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    portfolio.init();
    return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update); };
  });

  function addAccount() { editingAccount = undefined; selectedAccount = undefined; selectedPosition = undefined; modal = 'account'; }
  function editAccount(account: Account | undefined) { editingAccount = account; modal = 'account'; }
  function addAsset() {
    if (!portfolio.data?.accounts.some((account) => !account.archived && account.source !== 'debank')) {
      portfolio.notice = 'Add a manual account before adding your first asset.';
      addAccount();
      return;
    }
    if (modal !== 'account_detail') selectedAccount = undefined;
    editingPosition = undefined;
    modal = 'asset';
  }
  function showPosition(position: Position) { selectedPosition = position; modal = 'detail'; }
  function showAccount(account: Account) { selectedAccount = account; modal = 'account_detail'; }
  // Leaving an asset returns to the account it was opened from; canceling an edit returns to the asset.
  function closePosition() { selectedPosition = undefined; modal = currentAccount ? 'account_detail' : null; }
  function cancelAsset() { modal = editingPosition ? 'detail' : currentAccount ? 'account_detail' : null; }
  async function run(action: () => Promise<unknown>) {
    error = ''; portfolio.notice = '';
    try {
      const result = await action();
      if (result === false) throw new Error(portfolio.error || 'The action could not be completed.');
    } catch (cause) { error = cause instanceof Error ? cause.message : 'The action could not be completed.'; }
  }
  async function mutate(action: string, payload: Record<string, unknown>) {
    if (!await portfolio.mutate(action, payload)) throw new Error(portfolio.error || 'The change could not be saved.');
  }
  async function done(action: string, payload: Record<string, unknown>, notice: string, next = () => { modal = null; }) { await mutate(action, payload); next(); portfolio.notice = notice; }
  const loadHistory = (from: string, to: string, details: boolean) => portfolio.loadHistory(from, to, details);
</script>

<svelte:head><title>{active.label} · Portfolio</title><meta name="description" content="A private overview of your accounts, assets and portfolio history." /></svelte:head>
<a class="skip-link" href="#main-content">Skip to content</a>
{#if portfolio.loading && !portfolio.data}
  <main id="main-content" class="loading-screen" aria-busy="true"><div class="brand dark"><span class="brand-mark">P</span>portfolio<span class="brand-dot">.</span></div><div class="skeleton wide-skeleton"></div><div class="skeleton"></div><p>Loading your saved portfolio…</p></main>
{:else if !portfolio.session && !portfolio.demo}
  <SignIn joining={section === 'join'} {error} onsignin={() => run(() => portfolio.signIn())} />
{:else}
  <div class="app-shell">
    <aside class="sidebar">
      <a class="brand" href="/"><span class="brand-mark">P</span>portfolio<span class="brand-dot">.</span></a>
      <nav aria-label="Main navigation">
        {#each navigation as item}<a href={item.href} class:active={active.id === item.id} aria-current={active.id === item.id ? 'page' : undefined}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={item.icon} /></svg><span>{item.label}</span></a>{/each}
      </nav>
      <div class="sidebar-bottom">
        <div class="privacy-note" role="status"><span class="privacy-dot" class:offline></span>{offline ? 'Offline' : portfolio.demo ? 'Local demo' : 'Online'}<small>{offline ? 'Saved data only' : portfolio.demo ? 'Changes stay in this browser' : 'Private workspace · synced'}</small></div>
        <ThemeSwitch />
        <a class="profile-link" href="/settings"><span class="avatar">{(portfolio.profile?.email ?? 'You').slice(0, 1).toUpperCase()}</span><span>My portfolio<small>{portfolio.demo ? 'Demo mode' : portfolio.profile?.email ?? 'Personal account'}</small></span><span aria-hidden="true">↗</span></a>
      </div>
    </aside>
    <div class="workspace">
      <main id="main-content" class="main-content">
        <div class="page-heading">
          <div><h1>{active.label}</h1><p class="muted">{active.subtitle}</p></div>
          {#if active.id === 'overview' && !starting}
            <div class="inline-actions">
              <button class="button secondary" disabled={portfolio.busy || offline} onclick={() => run(() => portfolio.refresh())} title="Refresh market prices and exchange rates"><span class:rotating={portfolio.busy} aria-hidden="true">↻</span>{portfolio.busy ? 'Refreshing…' : 'Refresh prices'}</button>
              <button class="button primary" onclick={addAsset}>+ Add asset</button>
            </div>
          {/if}
        </div>
        {#if portfolio.demo}<div class="demo-banner"><strong>Demo workspace</strong> Changes stay in this browser. Configure Supabase for private cloud persistence.</div>{/if}
        {#if offline}<p class="notice warning" role="status">You’re offline. Saved data is shown; edits cannot be saved until the connection returns.</p>{/if}
        {#if portfolio.error || error}<div class="notice error" role="alert"><strong>Something needs attention</strong><p>{error || portfolio.error}</p><button class="button secondary small" onclick={() => run(() => portfolio.load())}>Try again</button></div>{/if}
        {#if portfolio.notice}<div class="notice" role="status"><span>{portfolio.notice}</span><button class="icon-button" aria-label="Dismiss notification" onclick={() => portfolio.notice = ''}>×</button></div>{/if}

        {#if portfolio.data && portfolio.valuation}
          {#if active.id === 'overview'}
            <Overview data={portfolio.data} valuation={portfolio.valuation} onselect={showPosition} onaddasset={addAsset} onaddaccount={addAccount} oneditaccount={editAccount} onopenaccount={showAccount} onrange={loadHistory} />
          {:else if active.id === 'assets'}
            <Assets data={portfolio.data} valuation={portfolio.valuation} onselect={showPosition} onadd={addAsset} onaccount={showAccount} onrange={loadHistory} />
          {:else if active.id === 'accounts'}
            <Accounts refreshRuns={portfolio.refreshRuns} data={portfolio.data} valuation={portfolio.valuation} busy={portfolio.busy} onadd={addAccount} onedit={editAccount}
              onselect={showAccount}
              onarchive={(account) => account.archived ? mutate('save_account', { account: { ...account, archived: false } }) : mutate('archive_account', { id: account.id, version: account.version })}
              onrefresh={async (id) => { if (!await portfolio.refresh(id)) throw new Error(portfolio.error); }} />
          {:else if active.id === 'history'}
            <HistoryChart snapshots={portfolio.data.snapshots} onrange={loadHistory} historyStartedAt={portfolio.data.settings.observationStartedAt} settings={portfolio.data.settings} detailed />
            <p class="history-note">History starts with your first saved observation. Value change includes deposits and withdrawals; it is not investment return.</p>
          {:else}
            <Settings />
          {/if}
        {:else if portfolio.session}
          <div class="empty-state"><h2>Your invitation is needed</h2><p>This Google account has no active portfolio. Open your invitation link or ask the operator for a new one.</p><button class="button secondary" onclick={() => run(() => portfolio.signOut())}>Sign out</button></div>
        {/if}
        <footer class="workspace-footer"><span>All values in USD</span><span>Times in {portfolio.data?.settings.timezone?.replaceAll('_', ' ') ?? 'UTC'}</span></footer>
      </main>
    </div>
  </div>
{/if}

{#if portfolio.data && portfolio.valuation}
  {#if modal === 'account'}
    <Modal title={editingAccount ? 'Edit account' : 'Add account'} dirty={formDirty} onclose={() => modal = null}>
      {#snippet children(close)}<AccountForm account={editingAccount} data={portfolio.data!} ownerId={portfolio.profile!.id} busy={portfolio.busy} {offline} onsave={(account) => done('save_account', { account }, 'Account saved.')} oncancel={close} bind:dirty={formDirty} />{/snippet}
    </Modal>
  {:else if modal === 'asset'}
    <Modal title={editingPosition ? 'Edit asset' : 'Add asset'} dirty={formDirty} onclose={cancelAsset}>
      {#snippet children(close)}<AssetForm position={editingPosition} accountId={selectedAccount?.id} data={portfolio.data!} ownerId={portfolio.profile!.id} busy={portfolio.busy} {offline} onsave={(position) => done('save_position', { position }, 'Asset saved.', closePosition)} oncancel={close} bind:dirty={formDirty} />{/snippet}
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
        onclose={() => done('close_position', { id: position.id, version: position.version }, 'Position closed. Your history is preserved.', closePosition)} />
    </Modal>
  {:else if modal === 'account_detail' && currentAccount}
    <Modal title={currentAccount.name} website={currentAccount.websiteUrl ?? null} wide onclose={() => { modal = null; selectedAccount = undefined; }}>
      <HistoryChart title="Account value" snapshots={portfolio.data.snapshots} onrange={loadHistory} historyStartedAt={portfolio.data.settings.observationStartedAt} settings={portfolio.data.settings} accountId={currentAccount.id} />
      <Assets data={portfolio.data} valuation={portfolio.valuation} onselect={showPosition} onadd={addAsset} onrange={loadHistory} accountId={currentAccount.id} />
    </Modal>
  {/if}
{/if}
