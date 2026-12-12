<script lang="ts">
  import { hint } from './hint';
  import { holdingAvailability } from '#lib/domain/index.ts';
  import type { Position, PortfolioSettings } from '#lib/domain/types.ts';
  import { clock } from '#lib/client/clock.ts';
  import { calendarDate } from './display';
  let { position, settings, compact = false, countdown = false }: { position: Position; settings: PortfolioSettings; compact?: boolean; countdown?: boolean } = $props();
  let now = $derived(clock.now);
  let availability = $derived(holdingAvailability(position, now));
  let locked = $derived(availability === 'locked');
  let label = $derived(locked ? position.unlockAt ? `Locked until ${calendarDate(position.unlockAt)}` : 'Locked — date unknown' : availability === 'unknown' ? 'Unknown' : 'Available');
  let days = $derived(locked && position.unlockAt ? Math.ceil((Date.parse(position.unlockAt) - Date.parse(now)) / 86_400_000) : null);
  let daysLeft = $derived(days === null ? null : `${days} ${days === 1 ? 'day' : 'days'} left`);
  let tooltip = $derived(compact && daysLeft ? `${label} (${daysLeft})` : label);
</script>

{#if !compact || locked}
  <span class="position-availability" class:compact class:locked {@attach hint(compact || countdown ? tooltip : undefined)}>
    {#if locked}<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="10" width="14" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3" /></svg>{/if}
    {compact && !position.unlockAt ? 'Locked' : countdown && locked ? daysLeft ?? 'Unlock date unknown' : label}
  </span>
{/if}

<style>
  .position-availability { display: inline-flex; align-items: center; gap: 4px; }
  .position-availability svg { width: 14px; height: 14px; flex: 0 0 14px; }
  .compact { display: flex; width: fit-content; margin-top: 3px; font-size: 11px; }
  .locked { color: var(--warning-ink); }
</style>
