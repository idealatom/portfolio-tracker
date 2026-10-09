<script lang="ts">
  import { currencyRegionsFor } from '#lib/catalog.ts';
  import 'flag-icons/css/flag-icons.min.css';
  let { currency }: { currency: string } = $props();
  let regions = $derived(currencyRegionsFor(currency));
</script>

<span class="currency-flags" class:single={regions.length === 1} aria-hidden="true">{#each regions as region}<span class={`fi fi-${region.toLowerCase()}`}></span>{:else}{currency}{/each}</span>
