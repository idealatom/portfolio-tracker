<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import { beforeNavigate, goto } from '$app/navigation';
  import { toasts } from '#lib/client/toasts.svelte.ts';
  import EntityIcon from './EntityIcon.svelte';
  import Modal from './Modal.svelte';
  type Discard = { title: string; message: string; action: string };
  let { title, onclose, children, wide = false, website, dirty = false, discard = { title: 'Discard changes?', message: 'Unsaved changes will be lost.', action: 'Discard' }, icon, actions }: { title: string; onclose: () => void; children: Snippet<[() => void]>; wide?: boolean; website?: string | null; dirty?: boolean; /** What closing a dirty dialog asks first. */ discard?: Discard; /** Replaces the website icon before the title. */ icon?: Snippet; /** Buttons beside the title; on a phone they take a row under it. */ actions?: Snippet } = $props();
  let dialog: HTMLDialogElement;
  // Each dialog names itself by its own title, also when one opens over another.
  const uid = $props.id();
  const titleId = `${uid}-title`;
  onMount(() => { dialog.showModal(); return toasts.raise(dialog); });
  /**
   * Leaving a dialog with unsaved changes asks first, in a dialog of the app's own: a browser's native confirm can be
   * suppressed, as embedded browsers do, which would leave the dialog impossible to close. `leaving` is what runs once
   * the changes are discarded.
   */
  let leaving = $state<(() => void) | null>(null);
  function close() { if (dirty) leaving = onclose; else onclose(); }
  beforeNavigate((navigation) => {
    if (!dirty) return;
    // Closing or reloading the tab is the browser's to confirm; a move within the app waits for an answer here.
    navigation.cancel();
    if (navigation.willUnload || !navigation.to) return;
    const { to } = navigation;
    const delta = navigation.type === 'popstate' ? navigation.delta : 0;
    leaving = () => { onclose(); if (delta) history.go(delta); else void goto(to.url); };
  });
  /**
   * A click on the backdrop closes the dialog. The header and body fill the dialog, so only the backdrop targets it.
   * The press must start there too: a text selection dragged out of a field ends on the backdrop and must not close.
   */
  let pressedBackdrop = false;
  /** The header draws its divider once the body scrolls under it. */
  let scrolled = $state(false);
</script>

<dialog bind:this={dialog} class:wide aria-labelledby={titleId} oncancel={(event) => { event.preventDefault(); close(); }} onpointerdown={(event) => pressedBackdrop = event.target === dialog} onclick={(event) => { if (pressedBackdrop && event.target === dialog) close(); }}>
  <div class="dialog-heading" class:scrolled class:with-actions={!!actions}><h2 id={titleId} class:with-icon={!!icon || !!website}>{#if icon || website}<span class="dialog-icon" aria-hidden="true">{#if icon}{@render icon()}{:else}<EntityIcon {website} label={title} />{/if}</span><span>{title}</span>{:else}{title}{/if}</h2>{#if actions}<div class="dialog-actions">{@render actions()}</div>{/if}<button class="icon-button dialog-close" type="button" onclick={close} aria-label="Close dialog">×</button></div>
  <div class="dialog-body" onscroll={(event) => scrolled = event.currentTarget.scrollTop > 0}>{@render children(close)}</div>
  {#if leaving}
    <Modal title={discard.title} onclose={() => leaving = null}>
      {#snippet children(keep)}
        <p class="discard-message">{discard.message}</p>
        <div class="form-actions"><button type="button" class="button secondary" onclick={keep}>Keep editing</button><button type="button" class="button danger" onclick={() => { const leave = leaving!; leaving = null; leave(); }}>{discard.action}</button></div>
      {/snippet}
    </Modal>
  {/if}
</dialog>

<style>
  .with-icon { display: flex; align-items: center; gap: 12px; }
  .discard-message { margin-top: 0; }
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
