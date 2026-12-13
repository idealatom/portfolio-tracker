<script lang="ts">
  import { evaluatePosition, quoteIndex } from '#lib/domain/index.ts';
  import type { PortfolioData, PortfolioValuation, Position } from '#lib/domain/types.ts';
  import AssetIcon from './AssetIcon.svelte';
  import AccountName from './AccountName.svelte';
  import PositionAvailability from './PositionAvailability.svelte';
  import PositionRoi from './PositionRoi.svelte';
  import { estimateMoney, positionName } from './display';
  import RollingNumber from './RollingNumber.svelte';

  let { data, valuation, onselect }: { data: PortfolioData; valuation: PortfolioValuation; onselect: (position: Position) => void } = $props();
  let quotes = $derived(quoteIndex(data.quotes));
  let rows = $derived(valuation.items.flatMap(item => {
    const position = data.positions.find(position => position.id === item.positionId);
    return position && item.direction === 'asset' && item.availability === 'locked' ? [{ position, item }] : [];
  }).sort((a, b) => (a.position.unlockAt ? Date.parse(a.position.unlockAt) : Infinity) - (b.position.unlockAt ? Date.parse(b.position.unlockAt) : Infinity) || a.position.name.localeCompare(b.position.name, 'en')));
</script>

{#if rows.length}
<div class="locked-assets" role="region" aria-label="Locked assets">
  <h3>Locked assets <small>{rows.length}</small></h3>
    <ul class="locked-holdings">{#each rows as { position, item } (position.id)}
      {@const investment = position.entryPrice === undefined ? undefined : evaluatePosition(position, data.instruments, quotes).investment}
      <li><button onclick={() => onselect(position)}>
        <AssetIcon {position} instrument={position.privateInstrument ?? data.instruments.find(instrument => instrument.id === position.instrumentId)} />
        <span class="locked-name"><strong>{positionName(position)}</strong><small><AccountName account={data.accounts.find(account => account.id === position.accountId)} /></small></span>
        <span class="locked-value">
          <strong><RollingNumber text={estimateMoney(item.valueUsd, item)} value={item.valueUsd} /></strong>
          {#if investment && investment.roiPercent !== null}<PositionRoi {investment} currency={position.currency} />{/if}
          <PositionAvailability {position} settings={data.settings} countdown />
        </span>
      </button></li>
    {/each}</ul>
</div>
{/if}

<style>
  .locked-assets { border-top: 1px solid var(--line); margin-top: 16px; padding-top: 14px; min-width: 0; }
  h3 { font-size: 13px; font-weight: 600; display: flex; justify-content: space-between; align-items: baseline; gap: 10px; margin-bottom: 4px; }
  h3 small { font-weight: 400; color: var(--muted); font-size: 12px; }
  .locked-holdings { list-style: none; margin: 0 -8px; padding: 0; }
  li + li { border-top: 1px solid var(--line-soft); }
  button { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 60px; border: 0; border-radius: 8px; padding: 8px; background: transparent; color: var(--ink); text-align: left; }
  button:hover { background: var(--row-hover); }
  button :global(.asset-icon) { width: 30px; min-width: 30px; height: 30px; }
  .locked-name { min-width: 0; flex: 1; overflow-wrap: anywhere; }
  strong { font-size: 13px; font-weight: 550; }
  small { display: block; margin-top: 3px; color: var(--muted); font-size: 12px; }
  .locked-value { display: flex; flex-direction: column; align-items: flex-end; gap: 3px; max-width: 48%; text-align: right; font-size: 12px; font-variant-numeric: tabular-nums; }
</style>
