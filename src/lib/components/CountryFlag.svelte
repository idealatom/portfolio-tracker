<script lang="ts">
  import 'flag-icons/css/flag-icons.min.css';
  let { code }: { code: string } = $props();
</script>

{#if code === 'decentralised'}
  <svg class="country-flag decentralised" viewBox="0 0 20 20" aria-hidden="true">
    <path d="M10 3 4 7v6l6 4 6-4V7L10 3ZM4 7l6 4 6-4M10 11v6" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
    <circle cx="10" cy="3" r="1.5" /><circle cx="4" cy="7" r="1.5" /><circle cx="16" cy="7" r="1.5" /><circle cx="10" cy="11" r="1.5" /><circle cx="4" cy="13" r="1.5" /><circle cx="16" cy="13" r="1.5" /><circle cx="10" cy="17" r="1.5" />
  </svg>
{:else}
  <span class={`country-flag fi fis fi-${code.toLowerCase()}`} aria-hidden="true"></span>
{/if}

<style>
  .country-flag {
    font-size: 20px;
    width: 1em;
    height: 1em;
    flex: none;
    border-radius: 50%;
    box-shadow: inset 0 0 0 1px var(--line);
  }
  .decentralised { color: var(--accent); background: var(--fill); padding: 2px; box-sizing: border-box; }
</style>
