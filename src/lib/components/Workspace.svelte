<script lang="ts">
  import { onMount } from 'svelte';
  import { portfolio } from '#lib/client/portfolio.svelte.ts';
  import { groupValuation } from '#lib/domain/index.ts';
  import type { Account, Position } from '#lib/domain/types.ts';
  import Modal from './Modal.svelte';
  import AccountForm from './AccountForm.svelte';
  import AssetForm from './AssetForm.svelte';
  import Assets from './Assets.svelte';
  import AssetDetails from './AssetDetails.svelte';
  import Accounts from './Accounts.svelte';
  import AccountName from './AccountName.svelte';
  import { accountIconUrl } from '#lib/shared/icon-origins.ts';
  import Settings from './Settings.svelte';
  import HistoryChart from './HistoryChart.svelte';
  import AllocationChart from './AllocationChart.svelte';
  import LockedAssets from './LockedAssets.svelte';
  import RelativeTime from './RelativeTime.svelte';
  import { assetLabels, availabilityLabels, dateTime, qualityLabel, estimateMoney, combineStockGroups } from './display';
  let { section = 'overview' }: { section?: string } = $props();
  const navigation = [{ id: 'overview', label: 'Overview', icon: 'M3 3h7v18H3zM14 3h7v8h-7zM14 15h7v6h-7z', href: '/' }, { id: 'assets', label: 'Assets', icon: 'M4 21V11h4v10M10 21V3h4v18M16 21V7h4v14', href: '/assets' }, { id: 'accounts', label: 'Accounts', icon: 'M3 7h18v14H3zM3 7l9-4 9 4M7 11v6M12 11v6M17 11v6', href: '/accounts' }, { id: 'history', label: 'History', icon: 'M3 12a9 9 0 1 0 3-6M3 3v6h6M12 7v5l3 2', href: '/history' }, { id: 'settings', label: 'Settings', icon: 'M4 7h16M4 17h16M8 4v6M16 14v6', href: '/settings' }];
  let modal = $state<'account' | 'asset' | 'detail' | 'account_detail' | null>(null);
  let editingAccount = $state<Account | undefined>();
  let editingPosition = $state<Position | undefined>();
  let selectedAccount = $state<Account | undefined>();
  let selectedPosition = $state<Position | undefined>();
  let offline = $state(false);
  let error = $state('');
  let shownOwner: string | undefined;
  let active = $derived(navigation.find((item) => item.id === section) ?? navigation[0]);
  let allocation = $derived(portfolio.valuation ? combineStockGroups(groupValuation(portfolio.valuation, 'category')) : []);
  let accountAllocation = $derived(portfolio.valuation ? groupValuation(portfolio.valuation, 'account') : []);
  let availabilityAllocation = $derived(portfolio.valuation ? groupValuation(portfolio.valuation, 'availability') : []);
  let attention = $derived(portfolio.valuation?.items.filter((item) => item.includedInTotal && (item.valueUsd === null || item.stale || item.source === 'manual' && item.observedAt && Date.now() - Date.parse(item.observedAt) > 7 * 86400000)) ?? []);
  let currentPosition = $derived(portfolio.data?.positions.find((position) => position.id === selectedPosition?.id));
  let currentAccount = $derived(portfolio.data?.accounts.find((account) => account.id === selectedAccount?.id));
  let activeAccounts = $derived(portfolio.data?.accounts.filter(account => !account.archived) ?? []);
  let lockedValue = $derived.by(() => { const group = availabilityAllocation.find(group => group.key === 'locked'); return group ? estimateMoney(group.valueUsd, group) : '$0.00'; });
  let starting = $derived(portfolio.valuation?.totalCount === 0 && !portfolio.data?.snapshots.some(snapshot => snapshot.totalCount > 0));

  $effect(() => {
    const owner = portfolio.session?.user.id;
    if (owner !== shownOwner) {
      shownOwner = owner; modal = null; editingAccount = undefined; editingPosition = undefined; selectedAccount = undefined; selectedPosition = undefined; portfolio.notice = ''; error = '';
    }
  });

  onMount(() => {
    const update = () => offline = !navigator.onLine; update();
    window.addEventListener('online', update); window.addEventListener('offline', update);
    portfolio.init();
    return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update); };
  });
  function addAccount() { editingAccount = undefined; modal = 'account'; }
  function addAsset() { if (!portfolio.data?.accounts.some((account) => !account.archived && account.source !== 'debank')) { portfolio.notice = 'Add a manual account before adding your first asset.'; addAccount(); return; } if (modal !== 'account_detail') selectedAccount = undefined; editingPosition = undefined; modal = 'asset'; }
  function showPosition(position: Position) { selectedPosition = position; modal = 'detail'; }
  async function run(action: () => Promise<unknown>) { error = ''; portfolio.notice = ''; try { const result = await action(); if (result === false) throw new Error(portfolio.error || 'The action could not be completed.'); } catch (cause) { error = cause instanceof Error ? cause.message : 'The action could not be completed.'; } }
  async function mutate(action: string, payload: Record<string, unknown>) { if (!await portfolio.mutate(action, payload)) throw new Error(portfolio.error || 'The change could not be saved.'); }
  async function saveAccount(account: Account) { await mutate('save_account', { account }); modal = null; portfolio.notice = 'Account saved.'; }
  async function savePosition(position: Position) { await mutate('save_position', { position }); modal = null; portfolio.notice = 'Asset saved.'; }
  async function loadHistory(from: string, to: string, details: boolean) { return portfolio.loadHistory(from, to, details); }
</script>

<svelte:head><title>{active.label} · Portfolio</title><meta name="description" content="A private overview of your accounts, assets and portfolio history." /></svelte:head>
<a class="skip-link" href="#main-content">Skip to content</a>
{#if portfolio.loading && !portfolio.data}<main id="main-content" class="loading-screen" aria-busy="true"><div class="brand dark"><span class="brand-mark">P</span>portfolio<span class="brand-dot">.</span></div><div class="skeleton wide-skeleton"></div><div class="skeleton"></div><p>Loading your saved portfolio…</p></main>
{:else if !portfolio.session && !portfolio.demo}
  <main class="auth-layout" id="main-content"><div class="auth-story"><a class="brand" href="/"><span class="brand-mark">P</span>portfolio<span class="brand-dot">.</span></a><div><h1>Your whole portfolio.<br />A clearer picture.</h1><p>A private place for your cash, investments and wallets. See what you own, where it lives, and how its value changes.</p></div><span class="auth-footer">Private by default. Read-only wallet tracking.</span></div><div class="auth-panel"><div class="auth-card"><h2>{section === 'join' ? 'Your portfolio starts here' : 'Sign in to your portfolio'}</h2><p class="muted">{section === 'join' ? 'Sign in with Google to activate your one-time invitation and create your private portfolio.' : 'Use your invited Google account to continue on any device.'}</p>{#if !portfolio.configured}<div class="notice warning"><strong>Cloud connection is not configured</strong><p>Set the public Supabase URL and publishable key to enable sign-in. Your service-role key must stay on the server.</p></div>{/if}{#if portfolio.error || error}<p class="form-error" role="alert">{error || portfolio.error}</p>{/if}<button class="button primary google-button" disabled={!portfolio.configured || portfolio.busy} onclick={() => run(() => portfolio.signIn())}><span aria-hidden="true">G</span>{portfolio.busy ? 'Connecting…' : 'Continue with Google'}</button><p class="auth-note">New here? Ask the operator for a private invitation. Each invitation expires after seven days.</p></div></div></main>
{:else}
  <div class="app-shell"><aside class="sidebar"><a class="brand" href="/"><span class="brand-mark">P</span>portfolio<span class="brand-dot">.</span></a><nav aria-label="Main navigation">{#each navigation as item}<a href={item.href} class:active={active.id === item.id} aria-current={active.id === item.id ? 'page' : undefined}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={item.icon} /></svg><span>{item.label}</span></a>{/each}</nav><div class="sidebar-bottom"><div class="privacy-note" role="status"><span class="privacy-dot" class:offline></span>{offline ? 'Offline' : portfolio.demo ? 'Local demo' : 'Online'}<small>{offline ? 'Saved data only' : portfolio.demo ? 'Changes stay in this browser' : 'Private workspace · synced'}</small></div><a class="profile-link" href="/settings"><span class="avatar">{(portfolio.profile?.email ?? 'You').slice(0, 1).toUpperCase()}</span><span>My portfolio<small>{portfolio.demo ? 'Demo mode' : portfolio.profile?.email ?? 'Personal account'}</small></span><span aria-hidden="true">↗</span></a></div></aside>
  <div class="workspace"><main id="main-content" class="main-content"><div class="page-heading"><div><h1>{active.label}</h1><p class="muted">{active.id === 'overview' ? 'Everything you hold, in one place.' : active.id === 'assets' ? 'Every holding, with its source and confirmation date.' : active.id === 'accounts' ? 'Banks, brokers, exchanges and wallets where your assets live.' : active.id === 'history' ? 'Saved observations of your portfolio over time.' : 'Preferences, backups and data sources.'}</p></div>{#if active.id === 'overview' && !starting}<div class="inline-actions"><button class="button secondary" disabled={portfolio.busy || offline} onclick={() => run(() => portfolio.refresh())} title="Refresh market prices and exchange rates"><span class:rotating={portfolio.busy} aria-hidden="true">↻</span>{portfolio.busy ? 'Refreshing…' : 'Refresh prices'}</button><button class="button primary" onclick={addAsset}>+ Add asset</button></div>{/if}</div>
  {#if portfolio.demo}<div class="demo-banner"><strong>Demo workspace</strong> Changes stay in this browser. Configure Supabase for private cloud persistence.</div>{/if}
  {#if offline}<p class="notice warning" role="status">You’re offline. Saved data is shown; edits cannot be saved until the connection returns.</p>{/if}
  {#if portfolio.error || error}<div class="notice error" role="alert"><strong>Something needs attention</strong><p>{error || portfolio.error}</p><button class="button secondary small" onclick={() => run(() => portfolio.load())}>Try again</button></div>{/if}
  {#if portfolio.notice}<div class="notice" role="status"><span>{portfolio.notice}</span><button class="icon-button" aria-label="Dismiss notification" onclick={() => portfolio.notice = ''}>×</button></div>{/if}
  {#if portfolio.data && portfolio.valuation}
  {#if active.id === 'overview'}
    {#if starting}
      <section class="empty-state welcome-panel"><h2>{activeAccounts.length ? 'Add your first asset' : 'Start with your first account'}</h2><p>Add the bank, broker or wallet where you hold assets, then record a balance or investment. Your overview will appear here.</p><button class="button primary" onclick={activeAccounts.length ? addAsset : addAccount}>{activeAccounts.length ? 'Add your first asset' : 'Add your first account'}</button></section>
    {:else}
    <HistoryChart hero title={portfolio.valuation.quality === 'partial' ? 'Valued portion of portfolio' : 'Net worth'} current={portfolio.valuation} snapshots={portfolio.data.snapshots} onrange={loadHistory} historyStartedAt={portfolio.data.settings.observationStartedAt} settings={portfolio.data.settings}>
      {#snippet meta()}{#if portfolio.valuation!.quality !== 'complete'}<span class="status-badge warning" title={portfolio.valuation!.quality === 'partial' ? 'This is a partial valuation, not a lower bound. An unvalued liability could reduce the total.' : 'Some values have not been confirmed recently.'}>{qualityLabel(portfolio.valuation!.quality)}</span>{/if}{/snippet}
      {#snippet footer()}<dl class="kpi-strip">
        <div><dt>Assets</dt><dd>{estimateMoney(portfolio.valuation!.assetsUsd, portfolio.valuation!)}</dd></div>
        <div><dt>Liabilities</dt><dd class:negative={Number(portfolio.valuation!.liabilitiesUsd) !== 0}>{estimateMoney(portfolio.valuation!.liabilitiesUsd, portfolio.valuation!)}</dd></div>
        <div><dt>Locked</dt><dd>{lockedValue}</dd></div>
        <div><dt>Accounts</dt><dd>{activeAccounts.length} <small>· {portfolio.valuation!.valuedCount} of {portfolio.valuation!.totalCount} items valued</small></dd></div>
        <div><dt>Last observation</dt><dd>{#if portfolio.valuation!.latestObservedAt}<RelativeTime value={portfolio.valuation!.latestObservedAt} settings={portfolio.data!.settings} />{:else}Not available{/if}</dd></div>
      </dl>{/snippet}
    </HistoryChart>
    {#if portfolio.valuation.quality === 'partial'}<p class="notice warning">This is a partial valuation, not a lower bound. An unvalued liability could reduce the total.</p>{/if}
    {#if attention.length}<section class="attention-panel"><div class="attention-intro"><span class="attention-icon" aria-hidden="true">!</span><div><h2>Worth a quick check</h2><p>{attention.length} {attention.length === 1 ? 'item needs' : 'items need'} a price or a fresh confirmation.</p></div></div><div class="attention-list">{#each attention.slice(0, 4) as item}<button onclick={() => { const position = portfolio.data?.positions.find((position) => position.id === item.positionId); if (position) showPosition(position); else { editingAccount = portfolio.data?.accounts.find((account) => account.id === item.accountId); modal = 'account'; } }}><span>{#if item.positionId}{item.name}{:else}<AccountName account={portfolio.data.accounts.find(account => account.id === item.accountId)} />{/if}</span><small>{item.valueUsd === null ? 'Missing valuation' : item.stale ? 'Stale value' : 'Confirm balance'}</small><span aria-hidden="true">→</span></button>{/each}</div></section>{/if}
    <div class="overview-grid">
      <section class="allocation-panel"><div class="section-heading"><div><h2>Asset allocation</h2><p class="muted">By asset type · counted once</p></div></div>{#if allocation.length}<AllocationChart label="Asset allocation" groups={allocation.map(group => ({ ...group, label: assetLabels[group.key as keyof typeof assetLabels] ?? group.label }))} />{:else}<p class="muted allocation-empty">Your allocation will appear after you add an asset.</p>{/if}</section>
      <section class="allocation-panel"><div class="section-heading"><div><h2>By account</h2><p class="muted">Where your portfolio lives</p></div><a class="text-link" href="/accounts">View all <span aria-hidden="true">→</span></a></div>{#if accountAllocation.length}<AllocationChart label="By account" groups={accountAllocation}>{#snippet children(group)}<AccountName account={portfolio.data?.accounts.find(account => account.id === group.key)} />{/snippet}</AllocationChart>{:else}<p class="muted allocation-empty">Connect a bank, broker or public wallet.</p><button class="button secondary" onclick={() => addAccount()}>+ Add account</button>{/if}</section>
      <section class="allocation-panel availability-panel"><div class="section-heading"><div><h2>Asset availability</h2><p class="muted">What you can withdraw today · excludes liabilities</p></div></div><AllocationChart variant="bar" label="Asset availability" colors={['#147a6e', '#c39750', '#a9b6b9']} groups={availabilityAllocation.map(group => ({ ...group, label: availabilityLabels[group.key as keyof typeof availabilityLabels] ?? group.label }))} />{#if availabilityAllocation.some(group => group.key === 'unknown')}<p class="muted allocation-note">Wallet totals without recorded lock details have unknown availability.</p>{/if}<LockedAssets data={portfolio.data} valuation={portfolio.valuation} onselect={showPosition} /></section>
    </div>
    <Assets data={portfolio.data} valuation={portfolio.valuation} onselect={showPosition} onadd={addAsset} limit={8} />
    {/if}
  {:else if active.id === 'assets'}<Assets data={portfolio.data} valuation={portfolio.valuation} onselect={showPosition} onadd={addAsset} />
  {:else if active.id === 'accounts'}<Accounts refreshRuns={portfolio.refreshRuns} data={portfolio.data} valuation={portfolio.valuation} busy={portfolio.busy} onadd={addAccount} onedit={(account) => { editingAccount = account; modal = 'account'; }} onselect={(account) => { selectedAccount = account; modal = 'account_detail'; }} onarchive={async (account) => { if (account.archived) await mutate('save_account', { account: { ...account, archived: false } }); else await mutate('archive_account', { id: account.id, version: account.version }); }} onrefresh={async (id) => { if (!await portfolio.refresh(id)) throw new Error(portfolio.error); }} />
  {:else if active.id === 'history'}<HistoryChart snapshots={portfolio.data.snapshots} onrange={loadHistory} historyStartedAt={portfolio.data.settings.observationStartedAt} settings={portfolio.data.settings} detailed /><p class="history-note">History starts with your first saved observation. Value change includes deposits and withdrawals; it is not investment return.</p>
  {:else}<Settings />{/if}
  {:else if portfolio.session}<div class="empty-state"><h2>Your invitation is needed</h2><p>This Google account has no active portfolio. Open your invitation link or ask the operator for a new one.</p><button class="button secondary" onclick={() => run(() => portfolio.signOut())}>Sign out</button></div>{/if}
  <footer class="workspace-footer"><span>Portfolio · A clearer picture.</span><span>All values in USD · {portfolio.data?.settings.timezone ?? 'UTC'}</span></footer></main></div></div>
{/if}

{#if portfolio.data && portfolio.valuation}
{#if modal === 'account'}<Modal title={editingAccount ? 'Edit account' : 'Add account'} onclose={() => modal = null}><AccountForm account={editingAccount} data={portfolio.data} ownerId={portfolio.profile!.id} busy={portfolio.busy} {offline} onsave={saveAccount} oncancel={() => modal = null} /></Modal>
{:else if modal === 'asset'}<Modal title={editingPosition ? 'Edit asset' : 'Add asset'} onclose={() => modal = null}><AssetForm position={editingPosition} accountId={selectedAccount?.id} data={portfolio.data} ownerId={portfolio.profile!.id} busy={portfolio.busy} {offline} onsave={savePosition} oncancel={() => modal = null} /></Modal>
{:else if modal === 'detail' && currentPosition}<Modal title={currentPosition.name} wide onclose={() => modal = null}><AssetDetails onrange={loadHistory} position={currentPosition} data={portfolio.data} valuation={portfolio.valuation} busy={portfolio.busy || offline} onedit={() => { editingPosition = currentPosition; modal = 'asset'; }} onconfirm={async () => { await mutate('confirm_position', { id: currentPosition!.id, version: currentPosition!.version }); portfolio.notice = 'Balance confirmed.'; modal = null; }} onclose={async () => { await mutate('close_position', { id: currentPosition!.id, version: currentPosition!.version }); portfolio.notice = 'Position closed. Your history is preserved.'; modal = null; }} /></Modal>
{:else if modal === 'account_detail' && currentAccount}<Modal title={currentAccount.name} iconUrl={accountIconUrl(currentAccount.websiteUrl)} wide onclose={() => { modal = null; selectedAccount = undefined; }}><HistoryChart title="Account value" snapshots={portfolio.data.snapshots} onrange={loadHistory} historyStartedAt={portfolio.data.settings.observationStartedAt} settings={portfolio.data.settings} accountId={currentAccount.id} /><Assets data={portfolio.data} valuation={portfolio.valuation} onselect={showPosition} onadd={addAsset} accountId={currentAccount.id} /></Modal>{/if}
{/if}
