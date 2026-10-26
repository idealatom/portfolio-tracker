<script lang="ts">
  import type { PortfolioData, PortfolioValuation, Position } from '#lib/domain/types.ts';
  import AssetIcon from './AssetIcon.svelte';
  import AccountName from './AccountName.svelte';
  import PositionAvailability from './PositionAvailability.svelte';
  import { estimateMoney } from './display';

  let { data, valuation, onselect }: { data: PortfolioData; valuation: PortfolioValuation; onselect: (position: Position) => void } = $props();
  let rows = $derived(valuation.items.flatMap(item => {
    const position = data.positions.find(position => position.id === item.positionId);
    return position && item.direction === 'asset' && item.availability === 'locked' ? [{ position, item }] : [];
  }).sort((a, b) => (a.position.unlockAt ? Date.parse(a.position.unlockAt) : Infinity) - (b.position.unlockAt ? Date.parse(b.position.unlockAt) : Infinity) || a.position.name.localeCompare(b.position.name, 'en')));
</script>

<section class="allocation-panel locked-panel" aria-label="Locked assets">
  <div class="section-heading"><div><h2>Locked assets</h2><p class="muted">{rows.length} {rows.length === 1 ? 'position' : 'positions'} · Soonest unlock first</p></div></div>
  {#if rows.length}
    <ul class="locked-holdings">{#each rows as { position, item } (position.id)}
      <li><button onclick={() => onselect(position)}>
        <AssetIcon {position} instrument={position.privateInstrument ?? data.instruments.find(instrument => instrument.id === position.instrumentId)} />
        <span class="locked-name"><strong>{position.name}</strong><small><AccountName account={data.accounts.find(account => account.id === position.accountId)} /></small></span>
        <span class="locked-value"><strong>{estimateMoney(item.valueUsd, item)}</strong><PositionAvailability {position} settings={data.settings} countdown /></span>
      </button></li>
    {/each}</ul>
  {:else}
    <div class="locked-empty"><strong>No locked positions</strong><p class="muted">Holdings with a recorded lock will appear here.</p></div>
  {/if}
</section>

<style>
  .locked-panel { min-width: 0; }
  .locked-holdings { list-style: none; margin: 0; padding: 0; max-height: 336px; overflow-y: auto; }
  li + li { border-top: 1px solid var(--line); }
  button { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 76px; border: 0; padding: 12px 0; background: transparent; color: var(--ink); text-align: left; }
  button:hover { background: #f7f9fa; }
  .locked-name { min-width: 0; flex: 1; overflow-wrap: anywhere; }
  strong { font-size: 12px; font-weight: 550; }
  small { display: block; margin-top: 5px; color: var(--muted); font-size: 11px; }
  .locked-value { display: flex; flex-direction: column; align-items: flex-end; gap: 6px; max-width: 48%; text-align: right; font-size: 11px; font-variant-numeric: tabular-nums; }
  .locked-empty { padding: 28px 0; }
  .locked-empty p { margin-top: 7px; font-size: 12px; }
</style>
