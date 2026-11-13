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
  import { attentionReason, availabilityLabels, classLabels, estimateMoney, needsAttention, positionName, qualityLabel } from './display';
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
  let attention = $derived(valuation.items.filter(item => needsAttention(item)).map(item => ({ item, position: data.positions.find(position => position.id === item.positionId) })));
  const partialNote = 'This is a partial valuation, not a lower bound. An unvalued liability could reduce the total.';

  function review(item: PortfolioValuation['items'][number]) {
    const position = data.positions.find((position) => position.id === item.positionId);
    if (position) onselect(position);
    else oneditaccount(data.accounts.find((account) => account.id === item.accountId));
  }
</script>

{#if starting}
  <section class="empty-state welcome-panel">
    <h2>{activeAccounts.length ? 'Add your first asset' : 'Start with your first account'}</h2>
    <p>Add the bank, broker or wallet where you hold assets, then record a balance or investment. Your overview will appear here.</p>
    <button class="button primary" onclick={activeAccounts.length ? onaddasset : onaddaccount}>{activeAccounts.length ? 'Add your first asset' : 'Add your first account'}</button>
  </section>
{:else}
  <HistoryChart hero title={valuation.quality === 'partial' ? 'Valued portion of portfolio' : 'Net worth'} current={valuation} snapshots={data.snapshots} {onrange} historyStartedAt={data.settings.observationStartedAt} settings={data.settings}>
    {#snippet meta()}{#if valuation.quality !== 'complete'}<span class="status-badge warning" title={valuation.quality === 'partial' ? partialNote : 'Some values have not been confirmed recently.'}>{qualityLabel(valuation.quality)}</span>{/if}{/snippet}
    {#snippet footer()}
      <dl class="kpi-strip">
        <div><dt>Assets</dt><dd>{estimateMoney(valuation.assetsUsd, valuation)}</dd></div>
        <div><dt>Liabilities</dt><dd class:negative={Number(valuation.liabilitiesUsd) !== 0}>{estimateMoney(valuation.liabilitiesUsd, valuation)}</dd></div>
        <div><dt>Locked</dt><dd>{locked ? estimateMoney(locked.valueUsd, locked) : '$0.00'}</dd></div>
        <div><dt>Accounts</dt><dd>{activeAccounts.length} <small>· {valuation.valuedCount} of {valuation.totalCount} items valued</small></dd></div>
        <div><dt>Last observation</dt><dd>{#if valuation.latestObservedAt}<RelativeTime value={valuation.latestObservedAt} settings={data.settings} />{:else}Not available{/if}</dd></div>
      </dl>
    {/snippet}
  </HistoryChart>
  {#if valuation.quality === 'partial'}<p class="notice warning">{partialNote}</p>{/if}

  {#if attention.length}
    <section class="attention-panel">
      <div class="attention-intro"><span class="attention-icon" aria-hidden="true">!</span><div><h2>Worth a quick check</h2><p>{attention.length} {attention.length === 1 ? 'item needs' : 'items need'} a price or a fresh confirmation. Open one to update it or confirm it is unchanged.</p></div></div>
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
      <div class="section-heading"><div><h2>Asset allocation</h2><p class="muted">By asset class · deposits and stablecoins count as cash</p></div></div>
      {#if allocation.length}<AllocationChart label="Asset allocation" groups={allocation} onselect={(group) => goto(`/assets?class=${encodeURIComponent(group.key)}`)} />{:else}<p class="muted allocation-empty">Your allocation will appear after you add an asset.</p>{/if}
    </section>
    <section class="allocation-panel">
      <div class="section-heading"><div><h2>By account</h2><p class="muted">Where your portfolio lives</p></div><a class="text-link" href="/accounts">View all <span aria-hidden="true">→</span></a></div>
      {#if accountAllocation.length}
        <AllocationChart label="By account" groups={accountAllocation} onselect={onopenaccount ? (group) => { const account = data.accounts.find(account => account.id === group.key); if (account) onopenaccount(account); } : undefined}>{#snippet children(group)}<AccountName account={data.accounts.find(account => account.id === group.key)} />{/snippet}</AllocationChart>
      {:else}<p class="muted allocation-empty">Connect a bank, broker or public wallet.</p><button class="button secondary" onclick={onaddaccount}>+ Add account</button>{/if}
    </section>
    <section class="allocation-panel availability-panel">
      <div class="section-heading"><div><h2>Asset availability</h2><p class="muted">What you can withdraw today · excludes liabilities</p></div></div>
      <AllocationChart variant="bar" label="Asset availability" colorByKey={{ available: 'var(--chart-1)', locked: 'var(--chart-3)', unknown: 'var(--chart-neutral)' }} groups={availability} onselect={(group) => goto(`/assets?availability=${encodeURIComponent(group.key)}`)} />
      {#if availability.some(group => group.key === 'unknown')}<p class="muted allocation-note">Wallet totals without recorded lock details have unknown availability. <a class="text-link" href="/assets?availability=unknown">Show these holdings <span aria-hidden="true">→</span></a></p>{/if}
      <LockedAssets {data} {valuation} {onselect} />
    </section>
  </div>

  <Assets {data} {valuation} {onselect} onadd={onaddasset} onaccount={onopenaccount} {onrange} limit={8} />
{/if}
