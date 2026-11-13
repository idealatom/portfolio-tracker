<script lang="ts">
  import { assetTypeIcons } from './display';
  /** Line icon for an asset type or category such as cash, crypto or deposits. */
  let { type }: { type: string } = $props();
</script>

{#if assetTypeIcons[type]}<svg class="type-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={type === 'other' ? 3 : 1.6} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={assetTypeIcons[type]} /></svg>{/if}
