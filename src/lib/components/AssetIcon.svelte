<script lang="ts">
  import type { Instrument, Position } from '#lib/domain/types.ts';
  import EntityIcon from './EntityIcon.svelte';
  import CurrencyFlags from './CurrencyFlags.svelte';
  import { positionName } from './display';
  let { position, instrument, large = false }: { position: Position; instrument?: Instrument; large?: boolean } = $props();
  // Synced DeFi positions show the token, or the protocol when no single token applies; a manual position may name a website for its icon.
  let url = $derived(position.protocol ? instrument ? instrument.iconUrl : position.protocolIconUrl : position.iconUrl);
</script>

<span class="asset-icon" class:large role={position.assetType === 'cash' ? 'img' : undefined} aria-label={position.assetType === 'cash' ? `${position.currency} currency` : undefined} aria-hidden={position.assetType === 'cash' ? undefined : true}>
  {#if position.assetType === 'cash'}<CurrencyFlags currency={position.currency} />
  {:else}<EntityIcon {url} website={position.source === 'manual' ? position.websiteUrl : null} {instrument} label={/^[a-z]/i.test(instrument?.symbol ?? '') ? instrument!.symbol : positionName(position, instrument)} />{/if}
</span>
