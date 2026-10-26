<script lang="ts">
  import { isPositionLocked } from '#lib/domain/index.ts';
  import type { Position, PortfolioSettings } from '#lib/domain/types.ts';
  import { dateTime } from './display';
  let { position, settings, compact = false }: { position: Position; settings: PortfolioSettings; compact?: boolean } = $props();
  let now = $state(new Date().toISOString());
  $effect(() => {
    if (!position.unlockAt || position.closed) return;
    const timer = setInterval(() => now = new Date().toISOString(), 60_000);
    return () => clearInterval(timer);
  });
  let locked = $derived(isPositionLocked(position, now));
  let label = $derived(locked ? position.unlockAt ? `Locked until ${dateTime(position.unlockAt, settings)}` : 'Locked — date unknown' : 'Available');
</script>

{#if compact}{#if locked}<small title={label}>Locked</small>{/if}{:else}<span>{label}</span>{/if}
