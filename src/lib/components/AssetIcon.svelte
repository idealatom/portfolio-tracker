<script lang="ts">
  import type { Instrument, Position } from '#lib/domain/types.ts';
  import EntityIcon from './EntityIcon.svelte';
  import CurrencyFlags from './CurrencyFlags.svelte';
  let { position, instrument, large = false }: { position: Position; instrument?: Instrument; large?: boolean } = $props();
</script>

<span class="asset-icon" class:large role={position.assetType === 'cash' ? 'img' : undefined} aria-label={position.assetType === 'cash' ? `${position.currency} currency` : undefined} aria-hidden={position.assetType === 'cash' ? undefined : true}>
  {#if position.assetType === 'cash'}<CurrencyFlags currency={position.currency} />
  {:else}<EntityIcon url={position.protocol ? instrument?.iconUrl : position.iconUrl} {instrument} label={instrument?.symbol || position.name} />{/if}
</span>
