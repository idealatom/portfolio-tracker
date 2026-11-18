<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import { beforeNavigate } from '$app/navigation';
  import { toasts } from '#lib/client/toasts.svelte.ts';
  import EntityIcon from './EntityIcon.svelte';
  let { title, onclose, children, wide = false, website, dirty = false, discardMessage = 'Discard changes? Unsaved changes will be lost.', icon, actions }: { title: string; onclose: () => void; children: Snippet<[() => void]>; wide?: boolean; website?: string | null; dirty?: boolean; /** What closing a dirty dialog asks first. */ discardMessage?: string; /** Replaces the website icon before the title. */ icon?: Snippet; /** Buttons beside the title; on a phone they take a row under it. */ actions?: Snippet } = $props();
  let dialog: HTMLDialogElement;
  // Each dialog names itself by its own title, also when one opens over another.
  const uid = $props.id();
  const titleId = `${uid}-title`;
  onMount(() => { dialog.showModal(); return toasts.raise(dialog); });
  function canDiscard() { return !dirty || window.confirm(discardMessage); }
  function close() { if (canDiscard()) onclose(); }
  beforeNavigate(({ cancel, willUnload }) => { if (dirty && (willUnload || !canDiscard())) cancel(); });
</script>

<dialog bind:this={dialog} class:wide oncancel={(event) => { event.preventDefault(); close(); }} aria-labelledby={titleId}>
  <div class="dialog-heading" class:with-actions={!!actions}><h2 id={titleId} class:with-icon={!!icon || !!website}>{#if icon || website}<span class="dialog-icon" aria-hidden="true">{#if icon}{@render icon()}{:else}<EntityIcon {website} label={title} />{/if}</span><span>{title}</span>{:else}{title}{/if}</h2>{#if actions}<div class="dialog-actions">{@render actions()}</div>{/if}<button class="icon-button dialog-close" type="button" onclick={close} aria-label="Close dialog">×</button></div>
  {@render children(close)}
</dialog>

<style>
  .with-icon { display: flex; align-items: center; gap: 12px; }
  .with-icon > span { min-width: 0; }
  /* The title names the dialog; its icon is decoration. */
  .dialog-icon { display: flex; flex: none; }
  /* A logo beside the title is drawn a size up from the one in lists. */
  .dialog-icon > :global(.entity-icon) { width: 24px; height: 24px; flex-basis: 24px; font-size: 12px; }
  /* Title, actions and close share one row; a long title or a phone moves the actions to a row of their own. */
  .with-actions { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; grid-template-areas: 'title actions close'; }
  .with-actions > h2 { grid-area: title; }
  .with-actions > .dialog-actions { grid-area: actions; min-width: 0; }
  .with-actions > .dialog-close { grid-area: close; }
  @media (max-width: 700px) {
    .with-actions { grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: 'title close' 'actions actions'; row-gap: 12px; }
  }
</style>
