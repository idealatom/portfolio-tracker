<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import EntityIcon from './EntityIcon.svelte';
  let { title, onclose, children, wide = false, website, icon }: { title: string; onclose: () => void; children: Snippet; wide?: boolean; website?: string | null; /** Replaces the website icon before the title. */ icon?: Snippet } = $props();
  let dialog: HTMLDialogElement;
  onMount(() => { dialog.showModal(); });
</script>

<dialog bind:this={dialog} class:wide oncancel={(event) => { event.preventDefault(); onclose(); }} aria-labelledby="dialog-title">
  <div class="dialog-heading"><h2 id="dialog-title" class:with-icon={!!icon}>{#if icon}{@render icon()}<span>{title}</span>{:else}{#if website}<EntityIcon {website} label={title} /> {/if}{title}{/if}</h2><button class="icon-button" type="button" onclick={onclose} aria-label="Close dialog">×</button></div>
  {@render children()}
</dialog>

<style>
  .with-icon { display: flex; align-items: center; gap: 12px; }
  .with-icon > span { min-width: 0; }
</style>
