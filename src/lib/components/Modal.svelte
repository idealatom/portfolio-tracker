<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import { beforeNavigate } from '$app/navigation';
  import EntityIcon from './EntityIcon.svelte';
  let { title, onclose, children, wide = false, iconUrl, dirty = false }: { title: string; onclose: () => void; children: Snippet<[() => void]>; wide?: boolean; iconUrl?: string | null; dirty?: boolean } = $props();
  let dialog: HTMLDialogElement;
  onMount(() => { dialog.showModal(); });
  function canDiscard() { return !dirty || window.confirm('Discard changes? Unsaved changes will be lost.'); }
  function close() { if (canDiscard()) onclose(); }
  beforeNavigate(({ cancel, willUnload }) => { if (dirty && (willUnload || !canDiscard())) cancel(); });
</script>

<dialog bind:this={dialog} class:wide oncancel={(event) => { event.preventDefault(); close(); }} aria-labelledby="dialog-title">
  <div class="dialog-heading"><h2 id="dialog-title">{#if iconUrl}<EntityIcon url={iconUrl} label={title} /> {/if}{title}</h2><button class="icon-button" type="button" onclick={close} aria-label="Close dialog">×</button></div>
  {@render children(close)}
</dialog>
