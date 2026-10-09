<script lang="ts">
  import type { Instrument, Position } from '#lib/domain/types.ts';
  import { currencyRegionsFor } from '#lib/catalog.ts';
  import { iconOrigins } from '#lib/shared/icon-origins.ts';
  import 'flag-icons/css/flag-icons.min.css';
  let { position, instrument, large = false }: { position: Position; instrument?: Instrument; large?: boolean } = $props();
  let failed = $state(false);
  let iconUrl = $derived.by(() => {
    if (!instrument?.iconUrl) return null;
    try {
      const url = new URL(instrument.iconUrl);
      return url.protocol === 'https:' && !url.username && !url.password && iconOrigins.some((origin) => origin === url.origin) ? url.href : null;
    } catch { return null; }
  });
  $effect(() => { iconUrl; failed = false; });
  let regions = $derived(currencyRegionsFor(position.currency));
</script>

<span class="asset-icon" class:large role={position.assetType === 'cash' ? 'img' : undefined} aria-label={position.assetType === 'cash' ? `${position.currency} currency` : undefined} aria-hidden={position.assetType === 'cash' ? undefined : true}>
  {#if position.assetType === 'cash'}<span class="currency-flags" class:single={regions.length === 1}>{#each regions as region}<span class={`fi fi-${region.toLowerCase()}`} aria-hidden="true"></span>{:else}{position.currency}{/each}</span>
  {:else if iconUrl && !failed}<img src={iconUrl} alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror={() => failed = true} />
  {:else}{(instrument?.symbol ?? position.name).slice(0, 2).toUpperCase()}{/if}
</span>
