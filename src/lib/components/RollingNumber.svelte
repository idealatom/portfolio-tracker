<script lang="ts">
  import { untrack } from 'svelte';
  import { portfolio } from '#lib/client/portfolio.svelte.ts';
  import { Decimal } from '#lib/domain/index.ts';
  import { rollingParts, type RollingPart } from './display';
  /**
   * A figure whose changed digits roll in like a slot reel, green when new portfolio data raises it and red when it lowers it:
   * a price refresh, a sync or an edit. Text that changes without new data (another chart scope, another filter) just replaces it.
   * `value` is the amount behind the text, which gives the direction.
   */
  let { text, value }: { text: string; value: string | null | undefined } = $props();
  /** Long enough for the tint below to fade. */
  const SETTLE_MS = 1200;
  let roll = $state<{ up: boolean; parts: RollingPart[] } | null>(null);
  let last: { text: string; value: string | null | undefined; data: unknown } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  $effect.pre(() => {
    const seen = { text, value, data: portfolio.data };
    untrack(() => {
      const before = last;
      last = seen;
      if (!before || before.text === seen.text) return;
      const direction = before.data !== seen.data && before.value != null && seen.value != null ? new Decimal(seen.value).cmp(before.value) : 0;
      clearTimeout(timer);
      roll = direction ? { up: direction > 0, parts: rollingParts(before.text, seen.text) } : null;
      if (roll) timer = setTimeout(() => roll = null, SETTLE_MS);
    });
  });
  $effect(() => () => clearTimeout(timer));
</script>

{#if roll}{#key roll}<span class="rolling">{#each roll.parts as part}{#if part.old === undefined}{part.text}{:else}<span class="digit" class:down={!roll.up}><span class="reel" data-old={part.old}>{part.text}</span></span>{/if}{/each}</span>{/key}{:else}{text}{/if}

<style>
  .rolling { white-space: nowrap; }
  /* A window one line tall; the reel inside carries the new digit with the old one drawn above it (below when falling). */
  .digit { --tint: var(--accent-dark); display: inline-block; clip-path: inset(0 -0.25em); animation: tint 1.1s ease-in; }
  .digit.down { --tint: var(--red); }
  .reel { display: inline-block; position: relative; animation: roll-up .5s cubic-bezier(.25, 1.3, .5, 1); }
  .reel::before { content: attr(data-old); position: absolute; left: 0; top: -100%; }
  .down .reel { animation-name: roll-down; }
  .down .reel::before { top: 100%; }
  @keyframes roll-up { from { transform: translateY(100%); } }
  @keyframes roll-down { from { transform: translateY(-100%); } }
  @keyframes tint { from, 40% { color: var(--tint); } }
</style>
