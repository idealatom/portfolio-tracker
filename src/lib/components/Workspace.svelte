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
  import { assetLabels, dateTime, qualityLabel, estimateMoney } from './display';
  let { section = 'overview' }: { section?: string } = $props();
  const navigation = [{ id: 'overview', label: 'Overview', glyph: '◫', href: '/' }, { id: 'assets', label: 'Assets', glyph: '▥', href: '/assets' }, { id: 'accounts', label: 'Accounts', glyph: '▤', href: '/accounts' }, { id: 'history', label: 'History', glyph: '↗', href: '/history' }, { id: 'settings', label: 'Settings', glyph: '⚙', href: '/settings' }];
  let modal = $state<'account' | 'asset' | 'detail' | 'account_detail' | null>(null);
  let editingAccount = $state<Account | undefined>();
  let editingPosition = $state<Position | undefined>();
  let selectedAccount = $state<Account | undefined>();
  let selectedPosition = $state<Position | undefined>();
  let wallet = $state(false);
  let offline = $state(false);
  let notice = $state('');
  let error = $state('');
  let shownOwner: string | undefined;
  let active = $derived(navigation.find((item) => item.id === section) ?? navigation[0]);
  let allocation = $derived(portfolio.valuation ? groupValuation(portfolio.valuation, 'category') : []);
  let accountAllocation = $derived(portfolio.valuation ? groupValuation(portfolio.valuation, 'account') : []);
  let attention = $derived(portfolio.valuation?.items.filter((item) => item.includedInTotal && (item.valueUsd === null || item.stale || item.source === 'manual' && item.observedAt && Date.now() - Date.parse(item.observedAt) > 7 * 86400000)) ?? []);
  let currentPosition = $derived(portfolio.data?.positions.find((position) => position.id === selectedPosition?.id));
  let currentAccount = $derived(portfolio.data?.accounts.find((account) => account.id === selectedAccount?.id));

  $effect(() => {
    const owner = portfolio.session?.user.id;
    if (owner !== shownOwner) {
      shownOwner = owner; modal = null; editingAccount = undefined; editingPosition = undefined; selectedAccount = undefined; selectedPosition = undefined; notice = ''; error = '';
    }
  });

  onMount(() => {
    const update = () => offline = !navigator.onLine; update();
    window.addEventListener('online', update); window.addEventListener('offline', update);
    portfolio.init();
    return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update); };
  });
  function addAccount(isWallet = false) { editingAccount = undefined; wallet = isWallet; modal = 'account'; }
  function addAsset() { if (!portfolio.data?.accounts.some((account) => !account.archived && account.source !== 'debank')) { notice = 'Add a manual account before adding your first asset.'; addAccount(); return; } if (modal !== 'account_detail') selectedAccount = undefined; editingPosition = undefined; modal = 'asset'; }
  function showPosition(position: Position) { selectedPosition = position; modal = 'detail'; }
  async function run(action: () => Promise<unknown>, message = '') { error = ''; notice = ''; try { const result = await action(); if (result === false) throw new Error(portfolio.error || 'The action could not be completed.'); if (message) notice = message; } catch (cause) { error = cause instanceof Error ? cause.message : 'The action could not be completed.'; } }
  async function mutate(action: string, payload: Record<string, unknown>) { if (!await portfolio.mutate(action, payload)) throw new Error(portfolio.error || 'The change could not be saved.'); }
  async function saveAccount(account: Account) { await mutate('save_account', { account }); modal = null; notice = 'Account saved.'; }
  async function savePosition(position: Position) { await mutate('save_position', { position }); modal = null; notice = 'Asset saved.'; }
  async function loadHistory(from: string, to: string, details: boolean) { return portfolio.loadHistory(from, to, details); }
</script>

<svelte:head><title>{active.label} · Portfolio</title><meta name="description" content="A private overview of your accounts, assets and portfolio history." /></svelte:head>
<a class="skip-link" href="#main-content">Skip to content</a>
{#if portfolio.loading && !portfolio.data}<main class="loading-screen" aria-busy="true"><div class="brand dark"><span class="brand-mark">P</span>portfolio<span class="brand-dot">.</span></div><div class="skeleton wide-skeleton"></div><div class="skeleton"></div><p>Loading your saved portfolio…</p></main>
{:else if !portfolio.session && !portfolio.demo}
  <main class="auth-layout" id="main-content"><div class="auth-story"><a class="brand" href="/"><span class="brand-mark">P</span>portfolio<span class="brand-dot">.</span></a><div><p class="eyebrow">A little perspective.</p><h1>Your whole portfolio.<br />A clearer picture.</h1><p>A private place for your cash, investments and wallets. See what you own, where it lives, and how its value changes.</p></div><span class="auth-footer">Private by default. Read-only wallet tracking.</span></div><div class="auth-panel"><div class="auth-card"><span class="eyebrow">{section === 'join' ? 'You’re invited' : 'Welcome back'}</span><h2>{section === 'join' ? 'Your portfolio starts here' : 'Sign in to your portfolio'}</h2><p class="muted">{section === 'join' ? 'Sign in with Google to activate your one-time invitation and create your private portfolio.' : 'Use your invited Google account to continue on any device.'}</p>{#if !portfolio.configured}<div class="notice warning"><strong>Cloud connection is not configured</strong><p>Set the public Supabase URL and publishable key to enable sign-in. Your service-role key must stay on the server.</p></div>{/if}{#if portfolio.error || error}<p class="form-error" role="alert">{error || portfolio.error}</p>{/if}<button class="button primary google-button" disabled={!portfolio.configured || portfolio.busy} onclick={() => run(() => portfolio.signIn())}><span aria-hidden="true">G</span>{portfolio.busy ? 'Connecting…' : 'Continue with Google'}</button><p class="auth-note">New here? Ask the operator for a private invitation. Each invitation expires after seven days.</p></div></div></main>
{:else}
  <div class="app-shell"><aside class="sidebar"><a class="brand" href="/"><span class="brand-mark">P</span>portfolio<span class="brand-dot">.</span></a><span class="sidebar-label">YOUR WORKSPACE</span><nav aria-label="Main navigation">{#each navigation as item}<a href={item.href} class:active={active.id === item.id} aria-current={active.id === item.id ? 'page' : undefined}><span aria-hidden="true">{item.glyph}</span>{item.label}</a>{/each}</nav><div class="sidebar-bottom"><div class="privacy-note"><span class="privacy-dot"></span>Private workspace<small>{portfolio.demo ? 'Local demonstration' : 'Your accounts. Your view.'}</small></div><a class="profile-link" href="/settings"><span class="avatar">{(portfolio.profile?.email ?? 'You').slice(0, 1).toUpperCase()}</span><span>My portfolio<small>{portfolio.demo ? 'Demo mode' : portfolio.profile?.email ?? 'Personal account'}</small></span><span aria-hidden="true">↗</span></a></div></aside>
  <div class="workspace"><header class="topbar"><div class="breadcrumb">Workspace <span>/</span> <strong>{active.label}</strong></div><div class="topbar-status"><span class="status-dot" class:offline></span>{offline ? 'Offline' : portfolio.demo ? 'Local demo' : 'Online'}</div></header><main id="main-content" class="main-content"><div class="page-heading"><div><p class="eyebrow">YOUR PORTFOLIO, AT A GLANCE</p><h1>{active.label}</h1><p class="muted">{active.id === 'overview' ? 'A little clarity across everything you hold.' : active.id === 'assets' ? 'Every holding, with its source and confirmation date.' : active.id === 'accounts' ? 'Keep your assets connected to where they belong.' : active.id === 'history' ? 'Real observations. An honest picture over time.' : 'Your workspace, data and connections.'}</p></div>{#if active.id === 'overview'}<div class="inline-actions"><button class="button secondary" disabled={portfolio.busy || offline} onclick={() => run(() => portfolio.refresh(), 'Refresh finished. Check source status for details.')}><span class:rotating={portfolio.busy}>↻</span>{portfolio.busy ? 'Refreshing…' : 'Refresh available prices'}</button><button class="button primary" onclick={addAsset}>+ Add asset</button></div>{/if}</div>
  {#if portfolio.demo}<div class="demo-banner"><strong>Demo workspace</strong> Changes stay in this browser. Configure Supabase for private cloud persistence.</div>{/if}
  {#if offline}<p class="notice warning" role="status">You’re offline. Saved data is shown; edits cannot be saved until the connection returns.</p>{/if}
  {#if portfolio.error || error}<div class="notice error" role="alert"><strong>Something needs attention</strong><p>{error || portfolio.error}</p><button class="button secondary small" onclick={() => run(() => portfolio.load())}>Try again</button></div>{/if}
  {#if notice}<div class="notice success" role="status">{notice}<button class="icon-button" aria-label="Dismiss notification" onclick={() => notice = ''}>×</button></div>{/if}
  {#if portfolio.data && portfolio.valuation}
  {#if active.id === 'overview'}
    <section class="net-worth-section"><div class="net-worth-main"><span class="eyebrow">{portfolio.valuation.quality === 'partial' ? 'Valued portion of portfolio' : 'Net worth'}</span><div class="net-worth-value">{estimateMoney(portfolio.valuation.valueUsd, portfolio.valuation)}</div><div class="net-worth-meta"><span class="status-badge" class:warning={portfolio.valuation.quality !== 'complete'}>{qualityLabel(portfolio.valuation.quality)}</span><span>{portfolio.valuation.valuedCount} of {portfolio.valuation.totalCount} top-level items valued</span></div><p class="muted">Latest observation {dateTime(portfolio.valuation.latestObservedAt, portfolio.data.settings.timezone)}</p></div><div class="net-worth-side"><div><span>Positive positions</span><strong>{estimateMoney(portfolio.valuation.assetsUsd, portfolio.valuation)}</strong></div><div><span>Known liabilities</span><strong class="negative">{estimateMoney(portfolio.valuation.liabilitiesUsd, portfolio.valuation)}</strong></div><div><span>Active accounts</span><strong>{portfolio.data.accounts.filter((account) => !account.archived).length}<small> across your portfolio</small></strong></div></div></section>
    {#if portfolio.valuation.quality === 'partial'}<p class="notice warning">This is a partial valuation, not a lower bound. An unvalued liability could reduce the total.</p>{/if}
    <HistoryChart snapshots={portfolio.data.snapshots} onrange={loadHistory} historyStartedAt={portfolio.data.settings.observationStartedAt} timezone={portfolio.data.settings.timezone} />
    <div class="overview-columns"><section class="allocation-panel"><div class="section-heading"><div><h2>Asset allocation</h2><p class="muted">Independent values, counted once</p></div><span class="eyebrow">USD</span></div>{#if allocation.length}<div class="allocation-list">{#each allocation as group, index}<div class="allocation-row"><div><span class="allocation-square" style={`opacity:${1 - index * 0.09}`}></span><span>{assetLabels[group.key as keyof typeof assetLabels] ?? group.label}</span></div><strong>{estimateMoney(group.valueUsd, group)}</strong><span>{group.sharePercent === null ? '—' : `${Number(group.sharePercent).toFixed(1)}%`}</span></div>{/each}</div>{:else}<p class="muted allocation-empty">Your allocation will appear after you add an asset.</p>{/if}</section><section class="allocation-panel"><div class="section-heading"><div><h2>By account</h2><p class="muted">Where your portfolio lives</p></div><a class="text-link" href="/accounts">View all ↗</a></div><div class="allocation-list">{#each accountAllocation.slice(0, 5) as group}<div class="allocation-row account-allocation"><AccountName account={portfolio.data.accounts.find(account => account.id === group.key)} /><strong>{estimateMoney(group.valueUsd, group)}</strong></div>{/each}{#if !accountAllocation.length}<p class="muted allocation-empty">Connect a bank, broker or public wallet.</p><button class="button secondary" onclick={() => addAccount()}>+ Add account</button>{/if}</div></section></div>
    {#if attention.length}<section class="attention-panel"><div><h2>Worth a quick check</h2><p>{attention.length} {attention.length === 1 ? 'item needs' : 'items need'} a price or a fresh confirmation.</p></div><div class="attention-list">{#each attention.slice(0, 4) as item}<button onclick={() => { const position = portfolio.data?.positions.find((position) => position.id === item.positionId); if (position) showPosition(position); else { editingAccount = portfolio.data?.accounts.find((account) => account.id === item.accountId); modal = 'account'; } }}><span>{#if item.positionId}{item.name}{:else}<AccountName account={portfolio.data.accounts.find(account => account.id === item.accountId)} />{/if}</span><small>{item.valueUsd === null ? 'Missing valuation' : item.stale ? 'Stale value' : 'Confirm balance'}</small><span aria-hidden="true">↗</span></button>{/each}</div></section>{/if}
    <Assets data={portfolio.data} valuation={portfolio.valuation} onselect={showPosition} onadd={addAsset} />
  {:else if active.id === 'assets'}<Assets data={portfolio.data} valuation={portfolio.valuation} onselect={showPosition} onadd={addAsset} />
  {:else if active.id === 'accounts'}<Accounts refreshRuns={portfolio.refreshRuns} data={portfolio.data} valuation={portfolio.valuation} busy={portfolio.busy} onadd={addAccount} onedit={(account) => { editingAccount = account; modal = 'account'; }} onselect={(account) => { selectedAccount = account; modal = 'account_detail'; }} onarchive={async (account) => { if (account.archived) await mutate('save_account', { account: { ...account, archived: false } }); else await mutate('archive_account', { id: account.id, version: account.version }); }} onrefresh={async (id) => { if (!await portfolio.refresh(id)) throw new Error(portfolio.error); }} />
  {:else if active.id === 'history'}<HistoryChart snapshots={portfolio.data.snapshots} onrange={loadHistory} historyStartedAt={portfolio.data.settings.observationStartedAt} timezone={portfolio.data.settings.timezone} detailed /><p class="history-note">History starts with your first saved observation. Value change includes deposits and withdrawals; it is not investment return.</p>
  {:else}<Settings />{/if}
  {:else if portfolio.session}<div class="empty-state"><h2>Your invitation is needed</h2><p>This Google account has no active portfolio. Open your invitation link or ask the operator for a new one.</p><button class="button secondary" onclick={() => run(() => portfolio.signOut())}>Sign out</button></div>{/if}
  <footer class="workspace-footer"><span>Portfolio · A clearer picture.</span><span>All values in USD · {portfolio.data?.settings.timezone ?? 'UTC'}</span></footer></main></div></div>
{/if}

{#if portfolio.data && portfolio.valuation}
{#if modal === 'account'}<Modal title={editingAccount ? 'Edit account' : wallet ? 'Add wallet' : 'Add account'} onclose={() => modal = null}><AccountForm account={editingAccount} {wallet} data={portfolio.data} ownerId={portfolio.profile!.id} busy={portfolio.busy} {offline} onsave={saveAccount} oncancel={() => modal = null} /></Modal>
{:else if modal === 'asset'}<Modal title={editingPosition ? 'Edit asset' : 'Add asset'} onclose={() => modal = null}><AssetForm position={editingPosition} accountId={selectedAccount?.id} data={portfolio.data} ownerId={portfolio.profile!.id} busy={portfolio.busy} {offline} onsave={savePosition} oncancel={() => modal = null} /></Modal>
{:else if modal === 'detail' && currentPosition}<Modal title={currentPosition.name} wide onclose={() => modal = null}><AssetDetails onrange={loadHistory} position={currentPosition} data={portfolio.data} valuation={portfolio.valuation} busy={portfolio.busy || offline} onedit={() => { editingPosition = currentPosition; modal = 'asset'; }} onconfirm={async () => { await mutate('confirm_position', { id: currentPosition!.id, version: currentPosition!.version }); notice = 'Balance confirmed.'; modal = null; }} onclose={async () => { await mutate('close_position', { id: currentPosition!.id, version: currentPosition!.version }); notice = 'Position closed. Your history is preserved.'; modal = null; }} /></Modal>
{:else if modal === 'account_detail' && currentAccount}<Modal title={currentAccount.name} iconUrl={accountIconUrl(currentAccount.websiteUrl)} wide onclose={() => { modal = null; selectedAccount = undefined; }}><HistoryChart snapshots={portfolio.data.snapshots} onrange={loadHistory} historyStartedAt={portfolio.data.settings.observationStartedAt} timezone={portfolio.data.settings.timezone} accountId={currentAccount.id} /><Assets data={portfolio.data} valuation={portfolio.valuation} onselect={showPosition} onadd={addAsset} accountId={currentAccount.id} /></Modal>{/if}
{/if}
