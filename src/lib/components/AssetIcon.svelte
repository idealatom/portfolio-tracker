<script lang="ts">
  import type { Instrument, Position } from '#lib/domain/types.ts';
  import EntityIcon from './EntityIcon.svelte';
  import CurrencyFlags from './CurrencyFlags.svelte';
  import { positionName } from './display';
  let { position, instrument, large = false }: { position: Position; instrument?: Instrument; large?: boolean } = $props();
  // Manual positions may carry an uploaded icon; synced DeFi positions show the token, or the protocol when no single token applies.
  let url = $derived(position.source === 'manual' ? position.iconUrl : position.protocol ? instrument ? instrument.iconUrl : position.protocolIconUrl : position.iconUrl);
</script>

<span class="asset-icon" class:large role={position.assetType === 'cash' ? 'img' : undefined} aria-label={position.assetType === 'cash' ? `${position.currency} currency` : undefined} aria-hidden={position.assetType === 'cash' ? undefined : true}>
  {#if position.assetType === 'cash'}<CurrencyFlags currency={position.currency} />
  {:else}<EntityIcon {url} {instrument} label={/^[a-z]/i.test(instrument?.symbol ?? '') ? instrument!.symbol : positionName(position, instrument)} />{/if}
</span>
