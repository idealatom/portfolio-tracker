<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import { beforeNavigate } from '$app/navigation';
  import { toasts } from '#lib/client/toasts.svelte.ts';
  import EntityIcon from './EntityIcon.svelte';
  let { title, onclose, children, wide = false, website, dirty = false, discardMessage = 'Discard changes? Unsaved changes will be lost.', icon }: { title: string; onclose: () => void; children: Snippet<[() => void]>; wide?: boolean; website?: string | null; dirty?: boolean; /** What closing a dirty dialog asks first. */ discardMessage?: string; /** Replaces the website icon before the title. */ icon?: Snippet } = $props();
  let dialog: HTMLDialogElement;
  onMount(() => { dialog.showModal(); return toasts.raise(dialog); });
  function canDiscard() { return !dirty || window.confirm(discardMessage); }
  function close() { if (canDiscard()) onclose(); }
  beforeNavigate(({ cancel, willUnload }) => { if (dirty && (willUnload || !canDiscard())) cancel(); });
</script>

<dialog bind:this={dialog} class:wide oncancel={(event) => { event.preventDefault(); close(); }} aria-labelledby="dialog-title">
  <div class="dialog-heading"><h2 id="dialog-title" class:with-icon={!!icon}>{#if icon}<span class="dialog-icon" aria-hidden="true">{@render icon()}</span><span>{title}</span>{:else}{#if website}<EntityIcon {website} label={title} /> {/if}{title}{/if}</h2><button class="icon-button" type="button" onclick={close} aria-label="Close dialog">×</button></div>
  {@render children(close)}
</dialog>

<style>
  .with-icon { display: flex; align-items: center; gap: 12px; }
  .with-icon > span { min-width: 0; }
  /* The title names the dialog; its icon is decoration. */
  .dialog-icon { display: flex; flex: none; }
</style>
