<script lang="ts">
  import { hint } from './hint';
  import { theme, type ThemeChoice } from '#lib/client/theme.svelte.ts';
  /** The sidebar shows icons only; Settings shows labelled options for every screen width. */
  let { variant = 'sidebar' }: { variant?: 'sidebar' | 'settings' } = $props();
  const id = $props.id();
  const options: { value: ThemeChoice; label: string }[] = [{ value: 'system', label: 'Auto' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }];
</script>

{#snippet icon(value: ThemeChoice)}
  <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
    {#if value === 'system'}<circle cx="12" cy="12" r="8" /><path class="filled" d="M12 4a8 8 0 0 1 0 16Z" />
    {:else if value === 'light'}<circle cx="12" cy="12" r="3.5" /><path d="M12 3v2.2M12 18.8V21M3 12h2.2M18.8 12H21M5.6 5.6l1.6 1.6M16.8 16.8l1.6 1.6M5.6 18.4l1.6-1.6M16.8 7.2l1.6-1.6" />
    {:else}<path d="M19.5 14.6A7.5 7.5 0 0 1 9.4 4.5a7.6 7.6 0 1 0 10.1 10.1Z" />{/if}
  </svg>
{/snippet}

{#snippet choices()}
  {#each options as option (option.value)}
    <label {@attach hint(variant === 'sidebar' ? `${option.label} theme` : undefined)}>
      <input type="radio" name={`theme-${id}`} value={option.value} checked={theme.choice === option.value} onchange={() => theme.set(option.value)} />
      <span>{@render icon(option.value)}{#if variant === 'sidebar'}<i class="sr-only">{option.label}</i>{:else}{option.label}{/if}</span>
    </label>
  {/each}
{/snippet}

{#if variant === 'sidebar'}
  <div class="theme-switch" role="radiogroup" aria-labelledby={`theme-${id}-label`}>
    <span id={`theme-${id}-label`}>Theme</span>
    <div class="theme-options">{@render choices()}</div>
  </div>
{:else}
  <fieldset class="segmented-field theme-field">
    <legend>Theme</legend>
    <div class="segmented" role="radiogroup" aria-label="Theme">{@render choices()}</div>
  </fieldset>
{/if}

<style>
  .theme-icon { width: 16px; height: 16px; flex: 0 0 16px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
  .theme-icon .filled { fill: currentColor; stroke: none; }
  .theme-field .theme-icon { width: 15px; height: 15px; flex-basis: 15px; margin-right: 6px; }
  /* The sidebar is the dark navigation panel in both themes, so these colours are fixed. */
  .theme-switch { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 0 12px 18px; font-size: 11px; color: #aac0c5; }
  .theme-options { display: inline-flex; gap: 2px; padding: 2px; border: 1px solid #ffffff17; border-radius: 9px; background: #ffffff0a; }
  .theme-options label { position: relative; display: flex; }
  .theme-options input { position: absolute; inset: 0; width: 100%; height: 100%; min-height: 0; margin: 0; padding: 0; opacity: 0; cursor: pointer; }
  .theme-options label > span { display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 30px; border-radius: 7px; color: #8da5ad; transition: background .15s, color .15s; }
  .theme-options label:hover > span { color: #fff; }
  .theme-options label:has(input:checked) > span { background: #ffffff1f; color: #cfede1; }
  .theme-options label:has(input:focus-visible) > span { outline: 2px solid #8bc6af; outline-offset: 1px; }
</style>
