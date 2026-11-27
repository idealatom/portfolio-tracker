<script lang="ts">
  import { hint } from './hint';
  import { untrack } from 'svelte';
  import type { Instrument } from '#lib/domain/types.ts';
  import type { IconFallback } from './display';
  import EntityIcon from './EntityIcon.svelte';

  /** The one place an icon is chosen: a website's favicon replaces the automatic logo or the initials. */
  let { value = $bindable(), label, url, instrument, fallback, logo }: { value: string | null | undefined; label: string; url?: string | null; instrument?: Instrument; fallback?: IconFallback | null; logo?: string | null } = $props();
  const id = $props.id();
  // Look the icon up after typing pauses, not for every partial hostname.
  let preview = $state(untrack(() => value));
  let timer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    const next = value;
    clearTimeout(timer);
    timer = setTimeout(() => preview = next, 600);
    return () => clearTimeout(timer);
  });
</script>

<div class="website-icon-field">
  <label for={id}>Website for icon</label>
  <span class="asset-icon" {@attach hint('Icon preview')}><EntityIcon website={preview} {url} {instrument} {fallback} {logo} label={label.trim() || '?'} /></span>
  <input {id} type="url" value={value ?? ''} oninput={(event) => value = event.currentTarget.value.trim() || null} maxlength="2048" placeholder="Optional — e.g. https://ymtc.com" />
  <small>Its icon replaces the {instrument || url || logo ? 'automatic logo' : fallback ? 'address icon' : 'initials'}. Only the hostname is sent to the icon services.</small>
</div>

<style>
  .website-icon-field { display: grid; grid-template-columns: auto minmax(0, 1fr); column-gap: 12px; row-gap: 6px; align-items: center; }
  .website-icon-field label { grid-column: 1 / -1; }
  .website-icon-field small { grid-column: 2; color: var(--muted); font-size: 12px; line-height: 1.5; }
</style>
