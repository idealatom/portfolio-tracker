<script lang="ts">
  import { hint } from './hint';
  import { goto } from '$app/navigation';
  import { groupValuation } from '#lib/domain/index.ts';
  import { jurisdictionKey, jurisdictionName, UNSPECIFIED } from '#lib/domain/jurisdictions.ts';
  import JurisdictionIcon from './JurisdictionIcon.svelte';
  import type { Account, PortfolioData, PortfolioValuation, Position, Snapshot } from '#lib/domain/types.ts';
  import ActionIcon from './ActionIcon.svelte';
  import AccountName from './AccountName.svelte';
  import { layerColors } from './history-plot.ts';
  import AllocationChart from './AllocationChart.svelte';
  import Assets from './Assets.svelte';
  import HistoryChart from './HistoryChart.svelte';
  import LockedAssets from './LockedAssets.svelte';
  import RelativeTime from './RelativeTime.svelte';
  import SearchSelect from './SearchSelect.svelte';
  import RollingNumber from './RollingNumber.svelte';
  import { assetLabels, attentionReason, availabilityLabels, classLabels, combineStockGroups, overviewMoney, needsAttention, positionName, qualityLabel, staleSubject } from './display';
  let { data, valuation, starting, onselect, onaddasset, onaddaccount, oneditaccount, onopenaccount, onrange, onrefresh, refreshDisabled }: {
    data: PortfolioData;
    valuation: PortfolioValuation;
    /** Nothing is held now and no snapshot ever counted a holding. */
    starting: boolean;
    onselect: (position: Position) => void;
    onaddasset: () => void;
    onaddaccount: () => void;
    oneditaccount: (account: Account | undefined) => void;
    onopenaccount?: (account: Account) => void;
    onrefresh: () => void;
    refreshDisabled: boolean;
    onrange: (from: string, to: string, details: boolean) => Promise<Snapshot[]>;
  } = $props();
  let activeAccounts = $derived(data.accounts.filter(account => !account.archived));
  const allocationColors = {
    crypto: `var(${layerColors.crypto})`, equity: `var(${layerColors.equity})`, cash: `var(${layerColors.cash})`,
    private: `var(${layerColors.other})`, other: 'var(--chart-neutral)'
  };
  let allocation = $derived(groupValuation(valuation, 'assetClass').map(group => ({ ...group, label: classLabels[group.key as keyof typeof classLabels] ?? group.label })));
  let accountAllocation = $derived(groupValuation(valuation, 'account'));
  let jurisdictionAllocation = $derived.by(() => {
    const positions = new Map(data.positions.map(position => [position.id, position]));
    const accounts = new Map(data.accounts.map(account => [account.id, account]));
    return groupValuation(valuation, item => jurisdictionKey(item.positionId ? positions.get(item.positionId) : undefined, accounts.get(item.accountId)))
      .map(group => ({ ...group, label: jurisdictionName(group.key) }));
  });
  /** Shown once anything has a jurisdiction, set or by default; all unspecified, the panel would say nothing. */
  let showJurisdictions = $derived(jurisdictionAllocation.some(group => group.key !== UNSPECIFIED));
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
  let attention = $derived.by(() => {
    const positions = new Map(data.positions.map(position => [position.id, position]));
    const accounts = new Map(activeAccounts.map(account => [account.id, account]));
    const wallets = new Map<string, { account: Account; count: number }>();
    const entries = [];
    let total = 0, stalePrices = 0;
    for (const item of valuation.items) {
      if (!needsAttention(item)) continue;
      total++;
      const position = item.positionId ? positions.get(item.positionId) : undefined;
      const account = accounts.get(item.accountId);
      const subject = staleSubject(item, position);
      if (account?.source === 'debank' && subject === 'amount') {
        const group = wallets.get(account.id) ?? { account, count: 0 };
        group.count++;
        wallets.set(account.id, group);
      } else if (item.stale && item.valueUsd !== null && (subject === 'price' || subject === 'fx')) {
        stalePrices++;
      } else {
        entries.push({ item, position, account });
      }
    }
    return { total, wallets: [...wallets.values()], stalePrices, entries };
  });
</script>

{#if starting}
  <section class="empty-state welcome-panel">
    <h2>{activeAccounts.length ? 'Add your first asset' : 'Start with your first account'}</h2>
    <button class="button primary" onclick={activeAccounts.length ? onaddasset : onaddaccount}>{activeAccounts.length ? 'Add your first asset' : 'Add your first account'}</button>
  </section>
{:else}
  <HistoryChart hero title={selectedScope.label} current={headline} category={scopeCategory} accountId={scopeAccount} snapshots={data.snapshots} {onrange} historyStartedAt={data.settings.observationStartedAt} settings={data.settings}>
    {#snippet scope()}<div class="chart-scope"><SearchSelect label="Chart scope" hideLabel sort={false} bind:value={chartScope} options={scopeOptions} /></div>{/snippet}
    {#snippet meta()}{#if selectedScope.value === 'all' && valuation.quality !== 'complete'}<span class="status-badge warning" {@attach hint(valuation.quality === 'partial' ? 'Some items have no value yet; an unvalued liability could reduce the total.' : 'Some values have not been confirmed recently.')}>{qualityLabel(valuation.quality)}</span>{/if}{/snippet}
    {#snippet footer()}
      <dl class="kpi-strip">
        <div><dt>Assets</dt><dd><RollingNumber text={overviewMoney(valuation.assetsUsd, valuation)} value={valuation.assetsUsd} /></dd></div>
        <div><dt>Liabilities</dt><dd class:negative={Number(valuation.liabilitiesUsd) !== 0}><RollingNumber text={overviewMoney(valuation.liabilitiesUsd, valuation)} value={valuation.liabilitiesUsd} /></dd></div>
        <div><dt>Locked</dt><dd><RollingNumber text={locked ? overviewMoney(locked.valueUsd, locked) : overviewMoney('0')} value={locked?.valueUsd ?? '0'} /></dd></div>
        <div><dt>Accounts</dt><dd>{activeAccounts.length}{#if valuation.valuedCount < valuation.totalCount} <small>· {valuation.totalCount - valuation.valuedCount} unvalued</small>{/if}</dd></div>
        <div><dt>Last observation</dt><dd>{#if valuation.latestObservedAt}<RelativeTime value={valuation.latestObservedAt} settings={data.settings} />{:else}Not available{/if}</dd></div>
      </dl>
    {/snippet}
  </HistoryChart>

  {#if attention.total}
    <details class="attention-panel">
      <summary><span class="attention-icon" aria-hidden="true">!</span><span>Needs review · {attention.total}</span><span class="select-chevron" aria-hidden="true"></span></summary>
      <ul class="attention-list">
        {#each attention.wallets as { account, count } (account.id)}
          <li>
            <div><strong>{account.name}</strong><small>{count} {count === 1 ? 'value needs' : 'values need'} a fresh DeBank sync</small></div>
            {#if onopenaccount}<button class="button secondary small" onclick={() => onopenaccount(account)}><ActionIcon name="open" />Open wallet</button>
            {:else}<a class="text-link" href={`/accounts?review=${encodeURIComponent(account.id)}`}>Open wallet <span aria-hidden="true">→</span></a>{/if}
          </li>
        {/each}
        {#if attention.stalePrices}
          <li>
            <div><strong>Market prices</strong><small>{attention.stalePrices} {attention.stalePrices === 1 ? 'price is' : 'prices are'} outdated</small></div>
            <button class="button secondary small" disabled={refreshDisabled} onclick={onrefresh}><ActionIcon name="sync" />Refresh prices</button>
          </li>
        {/if}
        {#each attention.entries as { item, position, account } (item.key)}
          <li>
            <div><strong>{position ? positionName(position) : account?.name ?? item.name}</strong><small>{position && account ? `${account.name} · ` : ''}{attentionReason(item, position)}</small></div>
            {#if position}<button class="button secondary small" onclick={() => onselect(position)}>{position.source === 'manual' && item.valueUsd !== null ? 'Review balance' : 'Review valuation'}</button>
            {:else if account}<button class="button secondary small" onclick={() => oneditaccount(account)}>Review account value</button>{/if}
          </li>
        {/each}
      </ul>
    </details>
  {/if}

  <div class="overview-grid" class:with-jurisdictions={showJurisdictions}>
    <section class="allocation-panel">
      <div class="section-heading"><h2>Asset allocation</h2></div>
      {#if allocation.length}<AllocationChart label="Asset allocation" groups={allocation} colorByKey={allocationColors} onselect={(group) => goto(`/assets?class=${encodeURIComponent(group.key)}`)} />{:else}<p class="muted allocation-empty">No assets yet.</p>{/if}
    </section>
    <section class="allocation-panel">
      <div class="section-heading"><h2>By account</h2><a class="text-link" href="/accounts">View all <span aria-hidden="true">→</span></a></div>
      {#if accountAllocation.length}
        <AllocationChart label="By account" groups={accountAllocation} onselect={onopenaccount ? (group) => { const account = data.accounts.find(account => account.id === group.key); if (account) onopenaccount(account); } : undefined}>{#snippet children(group)}<AccountName account={data.accounts.find(account => account.id === group.key)} />{/snippet}</AllocationChart>
      {:else}<p class="muted allocation-empty">No accounts yet.</p><button class="button secondary" onclick={onaddaccount}><ActionIcon name="add" />Add account</button>{/if}
    </section>
    {#if showJurisdictions}
      <section class="allocation-panel">
        <div class="section-heading"><h2>By jurisdiction</h2></div>
        <AllocationChart label="By jurisdiction" groups={jurisdictionAllocation} colorByKey={{ [UNSPECIFIED]: 'var(--chart-neutral)' }} onselect={(group) => goto(`/assets?jurisdiction=${encodeURIComponent(group.key)}`)}>{#snippet children(group)}<span class="select-option-label"><JurisdictionIcon jurisdiction={group.key} />{group.label}</span>{/snippet}</AllocationChart>
      </section>
    {/if}
    <section class="allocation-panel availability-panel">
      <div class="section-heading"><h2>Asset availability</h2></div>
      <AllocationChart variant="bar" label="Asset availability" colorByKey={{ available: 'var(--chart-1)', locked: 'var(--chart-3)', unknown: 'var(--chart-neutral)' }} groups={availability} onselect={(group) => goto(`/assets?availability=${encodeURIComponent(group.key)}`)} />
      <LockedAssets {data} {valuation} {onselect} />
    </section>
  </div>

  <Assets {data} {valuation} {onselect} onadd={onaddasset} onaccount={onopenaccount} limit={8} />
{/if}
