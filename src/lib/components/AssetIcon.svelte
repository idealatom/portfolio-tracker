<script lang="ts">
  import type { Instrument, Position } from '#lib/domain/types.ts';
  import { currencyRegionsFor } from '#lib/catalog.ts';
  import EntityIcon from './EntityIcon.svelte';
  import 'flag-icons/css/flag-icons.min.css';
  let { position, instrument, large = false }: { position: Position; instrument?: Instrument; large?: boolean } = $props();
  let regions = $derived(currencyRegionsFor(position.currency));
</script>

<span class="asset-icon" class:large role={position.assetType === 'cash' ? 'img' : undefined} aria-label={position.assetType === 'cash' ? `${position.currency} currency` : undefined} aria-hidden={position.assetType === 'cash' ? undefined : true}>
  {#if position.assetType === 'cash'}<span class="currency-flags" class:single={regions.length === 1}>{#each regions as region}<span class={`fi fi-${region.toLowerCase()}`} aria-hidden="true"></span>{:else}{position.currency}{/each}</span>
  {:else}<EntityIcon url={position.protocol ? instrument?.iconUrl : position.iconUrl} {instrument} label={instrument?.symbol || position.name} />{/if}
</span>
