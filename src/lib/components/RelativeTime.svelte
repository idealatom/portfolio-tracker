<script lang="ts">
  import { onMount } from 'svelte';
  import type { PortfolioSettings } from '#lib/domain/types.ts';
  import { dateTime, relativeTime } from './display';
  let { value, settings }: { value: string; settings: PortfolioSettings } = $props();
  let now = $state(Date.now());
  onMount(() => { const timer = setInterval(() => now = Date.now(), 60_000); return () => clearInterval(timer); });
  let relative = $derived(relativeTime(value, now).replace(/^just now$/, 'Just now'));
</script>

<time datetime={value} title={dateTime(value, settings)}>{relative}</time>
