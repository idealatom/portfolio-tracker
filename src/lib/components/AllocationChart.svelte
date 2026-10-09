<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { ValuationGroup } from '#lib/domain/types.ts';
  import { Decimal } from '#lib/domain/index.ts';
  import { estimateMoney } from './display';
  let { groups, label, children }: { groups: ValuationGroup[]; label: string; children?: Snippet<[ValuationGroup]> } = $props();
  const colors = ['#147a6e', '#547fa1', '#c39750', '#7d72a3', '#68a299', '#bc7863', '#47705c', '#95a5bb'];
  let rows = $derived([...groups].sort((a, b) => new Decimal(b.valueUsd).cmp(a.valueUsd)));
  let total = $derived(rows.reduce((sum, group) => sum.plus(Decimal.max(0, group.valueUsd)), new Decimal(0)));
  let segments = $derived.by(() => {
    let offset = 0;
    return rows.map((group, index) => {
      const share = total.gt(0) ? new Decimal(group.valueUsd).div(total).times(100).toNumber() : 0;
      const segment = { group, share: Math.max(0, share), offset, color: colors[index % colors.length] };
      offset += segment.share;
      return segment;
    });
  });
</script>

<div class="allocation-chart">
  <svg viewBox="0 0 160 160" role="img" aria-label={`${label}: ${total.gt(0) ? 'share of positive balances' : 'no positive balances'}`}>
    <circle cx="80" cy="80" r="60" fill="none" stroke="#edf2f1" stroke-width="22" />
    {#each segments as segment (segment.group.key)}{#if segment.share > 0}
      <circle class="allocation-segment" cx="80" cy="80" r="60" pathLength="100" fill="none" stroke={segment.color} stroke-width="22" stroke-dasharray={`${segment.share} ${100 - segment.share}`} stroke-dashoffset={-segment.offset} transform="rotate(-90 80 80)"><title>{segment.group.label}: {estimateMoney(segment.group.valueUsd, segment.group)} · {segment.share.toFixed(1)}%</title></circle>
    {/if}{/each}
    <text x="80" y="78" text-anchor="middle" class="allocation-chart-label">{total.gt(0) ? 'Allocation' : 'No positive'}</text><text x="80" y="95" text-anchor="middle" class="allocation-chart-unit">{total.gt(0) ? 'USD' : 'balances'}</text>
  </svg>
</div>
<div class="allocation-list">{#each segments as { group, share, color } (group.key)}
  <div class="allocation-row"><div><span class="allocation-square" style:background={color}></span>{#if children}{@render children(group)}{:else}<span>{group.label}</span>{/if}</div><strong class:negative={new Decimal(group.valueUsd).lt(0)}>{estimateMoney(group.valueUsd, group)}{#if group.missingCount}<small>{group.missingCount} unvalued</small>{/if}</strong><span>{new Decimal(group.valueUsd).lt(0) || !total.gt(0) ? '—' : `${share.toFixed(1)}%`}</span></div>
{/each}</div>
{#if rows.some(group => new Decimal(group.valueUsd).lt(0) || group.missingCount)}<p class="muted allocation-note">The chart shows positive balances. Debts and unvalued positions remain listed above.</p>{/if}
