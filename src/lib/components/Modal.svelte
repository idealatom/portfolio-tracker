<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import EntityIcon from './EntityIcon.svelte';
  let { title, onclose, children, wide = false, website }: { title: string; onclose: () => void; children: Snippet; wide?: boolean; website?: string | null } = $props();
  let dialog: HTMLDialogElement;
  onMount(() => { dialog.showModal(); });
</script>

<dialog bind:this={dialog} class:wide oncancel={(event) => { event.preventDefault(); onclose(); }} aria-labelledby="dialog-title">
  <div class="dialog-heading"><h2 id="dialog-title">{#if website}<EntityIcon {website} label={title} /> {/if}{title}</h2><button class="icon-button" type="button" onclick={onclose} aria-label="Close dialog">×</button></div>
  {@render children()}
</dialog>
