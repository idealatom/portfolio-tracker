<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { portfolio } from '#lib/client/portfolio.svelte.ts';
  import { toasts } from '#lib/client/toasts.svelte.ts';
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
    { id: 'overview', label: 'Overview', href: '/', icon: 'M3 3h7v18H3zM14 3h7v8h-7zM14 15h7v6h-7z' },
    { id: 'assets', label: 'Assets', href: '/assets', icon: 'M4 21V11h4v10M10 21V3h4v18M16 21V7h4v14' },
    { id: 'accounts', label: 'Accounts', href: '/accounts', icon: 'M3 7h18v14H3zM3 7l9-4 9 4M7 11v6M12 11v6M17 11v6' },
    { id: 'settings', label: 'Settings', href: '/settings', icon: 'M4 7h16M4 17h16M8 4v6M16 14v6' }
  ];
  let modal = $state<'account' | 'asset' | 'detail' | 'account_detail' | null>(null);
  let formDirty = $state(false);
  let editingAccount = $state<Account | undefined>();
  let editingPosition = $state<Position | undefined>();
  let selectedAccount = $state<Account | undefined>();
  let selectedPosition = $state<Position | undefined>();
  let offline = $state(false);
  let shownOwner: string | undefined;
  let active = $derived(navigation.find((item) => item.id === section) ?? navigation[0]);
  let currentPosition = $derived(portfolio.data?.positions.find((position) => position.id === selectedPosition?.id));
  let currentAccount = $derived(portfolio.data?.accounts.find((account) => account.id === selectedAccount?.id));
  /** The sign-in page: for anyone signed out, and for a guest who asks for it or follows an invitation. */
  let signingIn = $derived((!portfolio.session && !portfolio.demo) || (portfolio.guest && (section === 'signin' || section === 'join')));
  /** Nothing held now or ever: the overview offers a first account or asset instead of a chart. */
  let starting = $derived(portfolio.valuation?.totalCount === 0 && !portfolio.history.holdings);

  $effect(() => {
    const owner = portfolio.session?.user.id;
    if (owner === shownOwner) return;
    shownOwner = owner;
    modal = null; editingAccount = undefined; editingPosition = undefined; selectedAccount = undefined; selectedPosition = undefined;
  });

  // History now lives on the overview chart; old links still land there.
  $effect(() => { if (section === 'history') void goto('/', { replaceState: true }); });
  // Someone already signed in has nothing to sign in to.
  $effect(() => { if (section === 'signin' && portfolio.session && !portfolio.guest) void goto('/', { replaceState: true }); });

  onMount(() => {
    const update = () => {
      const wasOffline = offline;
      offline = !navigator.onLine;
      if (offline) toasts.warning('Saved data is shown. Edits can’t be saved until the connection returns.', { key: 'offline', title: 'No connection', duration: 0 });
      else if (wasOffline) { toasts.resolve('offline'); toasts.success('Connection restored.', { key: 'offline' }); }
    };
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    portfolio.init({ chart: section === 'overview' });
    return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update); };
  });

  function addAccount() { editingAccount = undefined; selectedAccount = undefined; selectedPosition = undefined; modal = 'account'; }
  function editAccount(account: Account | undefined) { editingAccount = account; modal = 'account'; }
  function addAsset() {
    if (!portfolio.data?.accounts.some((account) => !account.archived && account.source !== 'debank')) {
      toasts.info('Add a manual account before adding your first asset.');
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

<svelte:head><title>{signingIn ? 'Sign in' : active.label} · Portfolio</title><meta name="description" content="A private overview of your accounts, assets and portfolio history." /></svelte:head>
<a class="skip-link" href="#main-content">Skip to content</a>
{#if portfolio.loading && !portfolio.data}
  <main id="main-content" class="loading-screen" aria-busy="true"><div class="brand dark"><span class="brand-mark">P</span>portfolio<span class="brand-dot">.</span></div><div class="skeleton wide-skeleton"></div><div class="skeleton"></div><p>Loading your saved portfolio…</p></main>
{:else if signingIn}
  <SignIn joining={section === 'join'} onsignin={() => run(() => portfolio.signIn())} />
{:else}
  <div class="app-shell">
    <aside class="sidebar">
      <a class="brand" href="/"><span class="brand-mark">P</span>portfolio<span class="brand-dot">.</span></a>
      <nav aria-label="Main navigation">
        {#each navigation as item}<a href={item.href} class:active={active.id === item.id} aria-current={active.id === item.id ? 'page' : undefined}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={item.icon} /></svg><span>{item.label}</span></a>{/each}
      </nav>
      <div class="sidebar-bottom">
        <ThemeSwitch />
        <a class="profile-link" href="/settings"><span class="avatar">{(portfolio.profile?.email ?? 'You').slice(0, 1).toUpperCase()}</span><span>My portfolio<small>{portfolio.demo ? 'Demo mode' : portfolio.profile?.email ?? 'Personal account'}</small></span><span aria-hidden="true">↗</span></a>
      </div>
    </aside>
    <div class="workspace">
      <main id="main-content" class="main-content">
        <div class="page-heading">
          <h1>{active.label}</h1>
          {#if active.id === 'overview' && !starting}
            <div class="inline-actions">
              <button class="button secondary" disabled={portfolio.busy || offline} onclick={() => run(() => portfolio.refresh())} title="Refresh market prices and exchange rates"><span class:rotating={portfolio.busy} aria-hidden="true">↻</span>{portfolio.busy ? 'Refreshing…' : 'Refresh prices'}</button>
              <button class="button primary" onclick={addAsset}>+ Add asset</button>
            </div>
          {:else if active.id === 'assets'}
            <div class="inline-actions"><button class="button primary" onclick={addAsset}>+ Add asset</button></div>
          {/if}
        </div>
        {#if portfolio.guest}<div class="demo-banner guest-banner"><p><strong>Demo portfolio</strong> Sample data to explore. Changes stay in this browser tab.</p><a class="button primary small" href="/signin">Sign in</a></div>
        {:else if portfolio.demo}<div class="demo-banner"><strong>Demo workspace</strong> Changes stay in this browser. Configure Supabase for private cloud persistence.</div>{/if}

        {#if portfolio.data && portfolio.valuation}
          {#if active.id === 'overview'}
            <Overview data={portfolio.data} valuation={portfolio.valuation} {starting} onselect={showPosition} onaddasset={addAsset} onaddaccount={addAccount} oneditaccount={editAccount} onopenaccount={showAccount} onrange={loadHistory} />
          {:else if active.id === 'assets'}
            <Assets data={portfolio.data} valuation={portfolio.valuation} onselect={showPosition} onadd={addAsset} onaccount={showAccount} />
          {:else if active.id === 'accounts'}
            <Accounts refreshRuns={portfolio.refreshRuns} data={portfolio.data} valuation={portfolio.valuation} busy={portfolio.busy} onadd={addAccount} onedit={editAccount}
              onselect={showAccount}
              onarchive={async (account) => {
                if (account.archived) { await mutate('save_account', { account: { ...account, archived: false } }); toasts.success('Account restored.'); }
                else { await mutate('archive_account', { id: account.id, version: account.version }); toasts.success('Account archived.'); }
              }}
              ondelete={async (account) => { await mutate('delete_account', { id: account.id, version: account.version }); toasts.success('Account deleted.'); }}
              onrefresh={async (id) => { if (!await portfolio.refresh(id)) throw new Error(portfolio.error); }} />
          {:else}
            <Settings />
          {/if}
        {:else if portfolio.session}
          <div class="empty-state"><h2>Your invitation is needed</h2><p>This Google account has no active portfolio. Open your invitation link or ask the operator for a new one.</p><button class="button secondary" onclick={() => run(() => portfolio.signOut())}>Sign out</button></div>
        {/if}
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
        onclose={() => done('close_position', { id: position.id, version: position.version }, 'Position closed.', closePosition)} />
    </Modal>
  {:else if modal === 'account_detail' && currentAccount}
    <Modal title={currentAccount.name} website={currentAccount.websiteUrl ?? null} wide onclose={() => { modal = null; selectedAccount = undefined; }}>
      <HistoryChart title="Account value" snapshots={portfolio.data.snapshots} onrange={loadHistory} historyStartedAt={portfolio.data.settings.observationStartedAt} settings={portfolio.data.settings} accountId={currentAccount.id} />
      <Assets data={portfolio.data} valuation={portfolio.valuation} onselect={showPosition} onadd={addAsset} accountId={currentAccount.id} />
    </Modal>
  {/if}
{/if}
