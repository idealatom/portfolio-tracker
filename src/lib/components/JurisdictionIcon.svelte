<script lang="ts">
  import 'flag-icons/css/flag-icons.min.css';
  import { DECENTRALIZED, UNSPECIFIED } from '#lib/domain/jurisdictions.ts';
  /** A jurisdiction key: a country code shows its round flag; "decentralized" and "unspecified" have their own marks. */
  let { jurisdiction, size = 18 }: { jurisdiction: string; size?: number } = $props();
</script>

{#if jurisdiction === DECENTRALIZED}
  <svg class="jurisdiction-icon decentralized" style:--size={`${size}px`} viewBox="0 0 20 20" aria-hidden="true">
    <path d="M10 5.5 5.2 13.8h9.6Z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" />
    <circle cx="10" cy="5.5" r="2.2" /><circle cx="5.2" cy="13.8" r="2.2" /><circle cx="14.8" cy="13.8" r="2.2" />
  </svg>
{:else if jurisdiction === UNSPECIFIED}
  <svg class="jurisdiction-icon unspecified" style:--size={`${size}px`} viewBox="0 0 20 20" aria-hidden="true">
    <g fill="none" stroke="currentColor" stroke-width="1.3">
      <circle cx="10" cy="10" r="6" /><ellipse cx="10" cy="10" rx="2.6" ry="6" /><path d="M4 10h12" />
    </g>
  </svg>
{:else}
  <span class={`jurisdiction-icon fi fis fi-${jurisdiction.toLowerCase()}`} style:--size={`${size}px`} aria-hidden="true"></span>
{/if}

<style>
  .jurisdiction-icon {
    display: inline-block;
    width: var(--size);
    height: var(--size);
    flex: 0 0 var(--size);
    border-radius: 50%;
    box-shadow: inset 0 0 0 1px var(--line);
    vertical-align: middle;
  }
  .decentralized { color: var(--accent); background: var(--accent-soft); fill: currentColor; }
  .unspecified { color: var(--icon); background: var(--fill); }
</style>
