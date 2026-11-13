<script lang="ts">
  import { goto } from '$app/navigation';
  import { groupValuation } from '#lib/domain/index.ts';
  import type { Account, PortfolioData, PortfolioValuation, Position, Snapshot } from '#lib/domain/types.ts';
  import AccountName from './AccountName.svelte';
  import AllocationChart from './AllocationChart.svelte';
  import Assets from './Assets.svelte';
  import HistoryChart from './HistoryChart.svelte';
  import LockedAssets from './LockedAssets.svelte';
  import RelativeTime from './RelativeTime.svelte';
  import SearchSelect from './SearchSelect.svelte';
  import { assetLabels, attentionReason, availabilityLabels, classLabels, combineStockGroups, estimateMoney, needsAttention, positionName, qualityLabel } from './display';
  let { data, valuation, onselect, onaddasset, onaddaccount, oneditaccount, onopenaccount, onrange }: {
    data: PortfolioData;
    valuation: PortfolioValuation;
    onselect: (position: Position) => void;
    onaddasset: () => void;
    onaddaccount: () => void;
    oneditaccount: (account: Account | undefined) => void;
    onopenaccount?: (account: Account) => void;
    onrange: (from: string, to: string, details: boolean) => Promise<Snapshot[]>;
  } = $props();
  let activeAccounts = $derived(data.accounts.filter(account => !account.archived));
  let starting = $derived(valuation.totalCount === 0 && !data.snapshots.some(snapshot => snapshot.totalCount > 0));
  let allocation = $derived(groupValuation(valuation, 'assetClass').map(group => ({ ...group, label: classLabels[group.key as keyof typeof classLabels] ?? group.label })));
  let accountAllocation = $derived(groupValuation(valuation, 'account'));
  let availability = $derived(groupValuation(valuation, 'availability').map(group => ({ ...group, label: availabilityLabels[group.key as keyof typeof availabilityLabels] ?? group.label })));
  let locked = $derived(availability.find(group => group.key === 'locked'));
  // The chart shows the whole portfolio, one category or one account; saved history keeps totals for each.
  let chartScope = $state('all');
  let categoryGroups = $derived([...combineStockGroups(groupValuation(valuation, 'category'))].sort((a, b) => Number(b.valueUsd) - Number(a.valueUsd)));
  let netWorthTitle = $derived(valuation.quality === 'partial' ? 'Valued portion of portfolio' : 'Net worth');
  let scopeOptions = $derived([
    { value: 'all', label: netWorthTitle },
    ...categoryGroups.map(group => ({ value: `category:${group.key}`, label: assetLabels[group.key as keyof typeof assetLabels] ?? group.label, type: group.key, group: 'Asset types' })),
    ...[...activeAccounts].sort((a, b) => Number(accountAllocation.find(group => group.key === b.id)?.valueUsd ?? 0) - Number(accountAllocation.find(group => group.key === a.id)?.valueUsd ?? 0))
      .map(account => ({ value: `account:${account.id}`, label: account.name, website: account.websiteUrl ?? null, group: 'Accounts' }))
  ]);
  let selectedScope = $derived(scopeOptions.find(option => option.value === chartScope) ?? scopeOptions[0]);
  let scopeCategory = $derived(selectedScope.value.startsWith('category:') ? selectedScope.value.slice(9) : 'all');
  let scopeAccount = $derived(selectedScope.value.startsWith('account:') ? selectedScope.value.slice(8) : undefined);
  let scopeGroup = $derived(scopeAccount ? accountAllocation.find(group => group.key === scopeAccount) : scopeCategory !== 'all' ? categoryGroups.find(group => group.key === scopeCategory) : undefined);
  let headline = $derived(selectedScope.value === 'all' ? valuation : scopeGroup ?? { valueUsd: '0' });
  let attention = $derived(valuation.items.filter(item => needsAttention(item)).map(item => ({ item, position: data.positions.find(position => position.id === item.positionId) })));

  function review(item: PortfolioValuation['items'][number]) {
    const position = data.positions.find((position) => position.id === item.positionId);
    if (position) onselect(position);
    else oneditaccount(data.accounts.find((account) => account.id === item.accountId));
  }
</script>

{#if starting}
  <section class="empty-state welcome-panel">
    <h2>{activeAccounts.length ? 'Add your first asset' : 'Start with your first account'}</h2>
    <button class="button primary" onclick={activeAccounts.length ? onaddasset : onaddaccount}>{activeAccounts.length ? 'Add your first asset' : 'Add your first account'}</button>
  </section>
{:else}
  <HistoryChart hero title={selectedScope.label} current={headline} category={scopeCategory} accountId={scopeAccount} snapshots={data.snapshots} {onrange} historyStartedAt={data.settings.observationStartedAt} settings={data.settings}>
    {#snippet scope()}<div class="chart-scope"><SearchSelect label="Show" hideLabel sort={false} bind:value={chartScope} options={scopeOptions} /></div>{/snippet}
    {#snippet meta()}{#if selectedScope.value === 'all' && valuation.quality !== 'complete'}<span class="status-badge warning" title={valuation.quality === 'partial' ? 'Some items have no value yet; an unvalued liability could reduce the total.' : 'Some values have not been confirmed recently.'}>{qualityLabel(valuation.quality)}</span>{/if}{/snippet}
    {#snippet footer()}
      <dl class="kpi-strip">
        <div><dt>Assets</dt><dd>{estimateMoney(valuation.assetsUsd, valuation)}</dd></div>
        <div><dt>Liabilities</dt><dd class:negative={Number(valuation.liabilitiesUsd) !== 0}>{estimateMoney(valuation.liabilitiesUsd, valuation)}</dd></div>
        <div><dt>Locked</dt><dd>{locked ? estimateMoney(locked.valueUsd, locked) : '$0.00'}</dd></div>
        <div><dt>Accounts</dt><dd>{activeAccounts.length}{#if valuation.valuedCount < valuation.totalCount} <small>· {valuation.totalCount - valuation.valuedCount} unvalued</small>{/if}</dd></div>
        <div><dt>Last observation</dt><dd>{#if valuation.latestObservedAt}<RelativeTime value={valuation.latestObservedAt} settings={data.settings} />{:else}Not available{/if}</dd></div>
      </dl>
    {/snippet}
  </HistoryChart>

  {#if attention.length}
    <section class="attention-panel">
      <div class="attention-intro"><span class="attention-icon" aria-hidden="true">!</span><h2>Worth a quick check <small>{attention.length}</small></h2></div>
      <div class="attention-list">
        {#each attention.slice(0, 4) as { item, position }}
          <button onclick={() => review(item)}>
            <span>{#if position}{positionName(position)}{:else}<AccountName account={data.accounts.find(account => account.id === item.accountId)} />{/if}</span>
            <small>{attentionReason(item, position)}</small>
            <span aria-hidden="true">→</span>
          </button>
        {/each}
      </div>
    </section>
  {/if}

  <div class="overview-grid">
    <section class="allocation-panel">
      <div class="section-heading"><h2>Asset allocation</h2></div>
      {#if allocation.length}<AllocationChart label="Asset allocation" groups={allocation} onselect={(group) => goto(`/assets?class=${encodeURIComponent(group.key)}`)} />{:else}<p class="muted allocation-empty">No assets yet.</p>{/if}
    </section>
    <section class="allocation-panel">
      <div class="section-heading"><h2>By account</h2><a class="text-link" href="/accounts">View all <span aria-hidden="true">→</span></a></div>
      {#if accountAllocation.length}
        <AllocationChart label="By account" groups={accountAllocation} onselect={onopenaccount ? (group) => { const account = data.accounts.find(account => account.id === group.key); if (account) onopenaccount(account); } : undefined}>{#snippet children(group)}<AccountName account={data.accounts.find(account => account.id === group.key)} />{/snippet}</AllocationChart>
      {:else}<p class="muted allocation-empty">No accounts yet.</p><button class="button secondary" onclick={onaddaccount}>+ Add account</button>{/if}
    </section>
    <section class="allocation-panel availability-panel">
      <div class="section-heading"><h2>Asset availability</h2></div>
      <AllocationChart variant="bar" label="Asset availability" colorByKey={{ available: 'var(--chart-1)', locked: 'var(--chart-3)', unknown: 'var(--chart-neutral)' }} groups={availability} onselect={(group) => goto(`/assets?availability=${encodeURIComponent(group.key)}`)} />
      <LockedAssets {data} {valuation} {onselect} />
    </section>
  </div>

  <Assets {data} {valuation} {onselect} onadd={onaddasset} onaccount={onopenaccount} {onrange} limit={8} />
{/if}
