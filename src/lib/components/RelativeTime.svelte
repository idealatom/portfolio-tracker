<script lang="ts">
  import { onMount } from 'svelte';
  import type { PortfolioSettings } from '#lib/domain/types.ts';
  import { dateTime } from './display';
  let { value, settings }: { value: string; settings: PortfolioSettings } = $props();
  let now = $state(Date.now());
  onMount(() => { const timer = setInterval(() => now = Date.now(), 60_000); return () => clearInterval(timer); });
  let relative = $derived.by(() => {
    const seconds = (Date.parse(value) - now) / 1000;
    const magnitude = Math.abs(seconds);
    if (magnitude < 60) return 'Just now';
    const [size, unit] = magnitude < 3600 ? [60, 'minute'] as const : magnitude < 86400 ? [3600, 'hour'] as const : magnitude < 2592000 ? [86400, 'day'] as const : magnitude < 31536000 ? [2592000, 'month'] as const : [31536000, 'year'] as const;
    return new Intl.RelativeTimeFormat('en', { numeric: 'auto' }).format(Math.trunc(seconds / size), unit);
  });
</script>

<time datetime={value} title={dateTime(value, settings)}>{relative}</time>
