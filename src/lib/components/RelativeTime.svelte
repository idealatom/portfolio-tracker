<script lang="ts">
  import { hint } from './hint';
  import { onMount } from 'svelte';
  import type { PortfolioSettings } from '#lib/domain/types.ts';
  import { dateTime, relativeTime } from './display';
  /** The time stands alone, as a table cell or a value, so it starts with a capital: "Yesterday", "3 days ago". */
  let { value, settings }: { value: string; settings: PortfolioSettings } = $props();
  let now = $state(Date.now());
  onMount(() => { const timer = setInterval(() => now = Date.now(), 60_000); return () => clearInterval(timer); });
  let relative = $derived(relativeTime(value, now).replace(/^./, (first) => first.toUpperCase()));
</script>

<time datetime={value} {@attach hint(dateTime(value, settings))}>{relative}</time>
