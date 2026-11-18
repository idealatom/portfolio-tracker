<script lang="ts">
  import { onMount } from 'svelte';
  import type { PortfolioSettings } from '#lib/domain/types.ts';
  import { dateTime, relativeTime } from './display';
  /** `capitalize` starts "Just now" with a capital when the time stands alone rather than after a word such as "Synced". */
  let { value, settings, capitalize = true }: { value: string; settings: PortfolioSettings; capitalize?: boolean } = $props();
  let now = $state(Date.now());
  onMount(() => { const timer = setInterval(() => now = Date.now(), 60_000); return () => clearInterval(timer); });
  let relative = $derived(capitalize ? relativeTime(value, now).replace(/^just now$/, 'Just now') : relativeTime(value, now));
</script>

<time datetime={value} title={dateTime(value, settings)}>{relative}</time>
