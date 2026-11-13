<script lang="ts">
  import type { Snippet } from 'svelte';
  import { Tooltip } from 'bits-ui';
  import type { ValuationGroup } from '#lib/domain/types.ts';
  import { Decimal } from '#lib/domain/index.ts';
  import { compactMoney, estimateMoney } from './display';
  let { groups, label, children, variant = 'donut', colors = [1, 2, 3, 4, 5, 6, 7, 8].map((index) => `var(--chart-${index})`), colorByKey, onselect }: {
    groups: ValuationGroup[]; label: string; children?: Snippet<[ValuationGroup]>; variant?: 'donut' | 'bar'; colors?: string[];
    /** Fixed colours for known keys, so a meaning keeps its colour whatever the value order. */
    colorByKey?: Record<string, string>;
    /** Makes legend rows and chart segments open the group, such as its account or its filtered asset list. */
    onselect?: (group: ValuationGroup) => void;
  } = $props();
  /** Keeps the tooltip trigger's own click handling and then opens the group. */
  function select(props: Record<string, unknown>, group: ValuationGroup) {
    return (event: MouseEvent) => { (props.onclick as ((event: MouseEvent) => void) | undefined)?.(event); onselect?.(group); };
  }
  let rows = $derived([...groups].sort((a, b) => new Decimal(b.valueUsd).cmp(a.valueUsd)));
  let total = $derived(rows.reduce((sum, group) => sum.plus(Decimal.max(0, group.valueUsd)), new Decimal(0)));
  let segments = $derived.by(() => {
    let offset = 0;
    return rows.map((group, index) => {
      const share = total.gt(0) ? new Decimal(group.valueUsd).div(total).times(100).toNumber() : 0;
      const point = (radius: number, percent: number) => {
        const angle = percent * Math.PI / 50 - Math.PI / 2;
        return `${80 + radius * Math.cos(angle)} ${80 + radius * Math.sin(angle)}`;
      };
      const middle = offset + Math.max(0, share) / 2, end = offset + Math.max(0, share);
      const path = `M ${point(72, offset)} A 72 72 0 0 1 ${point(72, middle)} A 72 72 0 0 1 ${point(72, end)} L ${point(54, end)} A 54 54 0 0 0 ${point(54, middle)} A 54 54 0 0 0 ${point(54, offset)} Z`;
      const percent = new Decimal(group.valueUsd).lt(0) || !total.gt(0) ? '—' : `${share > 0 && share < 0.1 ? '<0.1' : share.toFixed(1)}%`;
      const segment = { group, share: Math.max(0, share), offset, percent, path, color: colorByKey?.[group.key] ?? colors[index % colors.length] };
      offset += segment.share;
      return segment;
    });
  });
</script>

{#snippet tooltip(segment: typeof segments[number])}
  <Tooltip.Portal><Tooltip.Content role="tooltip" class="allocation-tooltip" sideOffset={8}>
    <span class="allocation-square" style:background={segment.color}></span><strong>{#if children}{@render children(segment.group)}{:else}{segment.group.label}{/if}</strong>
    <span>{estimateMoney(segment.group.valueUsd, segment.group)} · {segment.percent}</span>
    {#if segment.group.missingCount}<small>{segment.group.missingCount} unvalued</small>{/if}
  </Tooltip.Content></Tooltip.Portal>
{/snippet}

<Tooltip.Provider delayDuration={0}>
{#if variant === 'bar'}
  <div class="allocation-bar" role="img" aria-label={`${label}: ${total.gt(0) ? 'share of positive balances' : 'no positive balances'}`}>
    {#each segments as segment (segment.group.key)}{#if segment.share > 0}
      <Tooltip.Root><Tooltip.Trigger>
        {#snippet child({ props })}<span {...props} class="allocation-segment" class:selectable={!!onselect} style:width={`${segment.share}%`} style:background={segment.color} aria-label={segment.group.label} onclick={select(props, segment.group)}></span>{/snippet}
      </Tooltip.Trigger>{@render tooltip(segment)}</Tooltip.Root>
    {/if}{/each}
  </div>
{:else}
  <div class="allocation-chart">
    <svg viewBox="0 0 160 160" role="img" aria-label={`${label}: ${total.gt(0) ? 'share of positive balances' : 'no positive balances'}`}>
      <circle class="allocation-track" cx="80" cy="80" r="63" fill="none" stroke-width="18" />
      {#each segments as segment (segment.group.key)}{#if segment.share > 0}
        <Tooltip.Root><Tooltip.Trigger>
          {#snippet child({ props })}<path {...props} class="allocation-segment" class:selectable={!!onselect} d={segment.path} style:fill={segment.color} aria-label={segment.group.label} onclick={select(props, segment.group)} />{/snippet}
        </Tooltip.Trigger>{@render tooltip(segment)}</Tooltip.Root>
      {/if}{/each}
      <text x="80" y="80" text-anchor="middle" class="allocation-chart-label">{total.gt(0) ? compactMoney(total.toFixed()) : 'No positive'}</text><text x="80" y="97" text-anchor="middle" class="allocation-chart-unit">{total.gt(0) ? `${rows.length} ${rows.length === 1 ? 'group' : 'groups'}` : 'balances'}</text>
    </svg>
  </div>
{/if}
<div class="allocation-list">{#each segments as segment (segment.group.key)}
  {@const { group, color } = segment}
  <Tooltip.Root><Tooltip.Trigger class={onselect ? 'allocation-row selectable' : 'allocation-row'} onclick={() => onselect?.(group)}><span class="allocation-name"><span class="allocation-square" style:background={color}></span>{#if children}{@render children(group)}{:else}<span>{group.label}</span>{/if}</span><strong class:negative={new Decimal(group.valueUsd).lt(0)}>{estimateMoney(group.valueUsd, group)}{#if group.missingCount}<small>{group.missingCount} unvalued</small>{/if}</strong><span>{segment.percent}</span></Tooltip.Trigger>{@render tooltip(segment)}</Tooltip.Root>
{/each}</div>
</Tooltip.Provider>
{#if rows.some(group => new Decimal(group.valueUsd).lt(0) || group.missingCount)}<p class="muted allocation-note">The chart shows positive balances. Debts and unvalued positions remain listed above.</p>{/if}

<style>
  .allocation-bar { display: flex; height: 12px; border-radius: 999px; overflow: hidden; background: var(--fill); gap: 2px; margin: 4px 0 14px; }
  .allocation-track { stroke: var(--fill); }
  .allocation-bar :global(.allocation-segment) { display: block; height: 100%; min-width: 3px; }
  :global(.allocation-segment.selectable), :global(.allocation-row.selectable) { cursor: pointer; }
  /* The highlight reaches past the row with side shadows, which do not widen the list or make it scroll. */
  :global(.allocation-row.selectable:hover) { background: var(--row-hover); box-shadow: -6px 0 0 var(--row-hover), 6px 0 0 var(--row-hover); }
</style>
