<script lang="ts">
  import { flip } from 'svelte/animate';
  import { fly } from 'svelte/transition';
  import { toasts } from '#lib/client/toasts.svelte.ts';
  import ToastItem from './ToastItem.svelte';
  let root: HTMLElement;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const motion = (duration: number) => still ? 0 : duration;
  // A modal dialog makes the rest of the page inert and covers it, so toasts move into the open dialog.
  $effect(() => {
    const host = toasts.hosts.at(-1) ?? document.body;
    if (root.parentElement !== host) host.append(root);
  });
</script>

<section bind:this={root} class="toaster" aria-label="Notifications" aria-live="polite" aria-relevant="additions text">
  <ol>
    {#each toasts.items as toast (toast.id)}
      <li animate:flip={{ duration: motion(200) }} in:fly={{ x: 28, duration: motion(220), opacity: 0 }} out:fly={{ x: 28, duration: motion(160), opacity: 0 }}>
        <ToastItem {toast} />
      </li>
    {/each}
  </ol>
</section>

<style>
  .toaster {
    position: fixed; right: 20px; bottom: 20px; z-index: 60;
    width: min(380px, calc(100vw - 32px));
    pointer-events: none;
  }
  ol { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 10px; }
  li { pointer-events: auto; }
  /* Phones keep the toasts above the bottom navigation. */
  @media (max-width: 680px) {
    .toaster { left: 12px; right: 12px; width: auto; bottom: calc(77px + env(safe-area-inset-bottom)); }
  }
  @media print { .toaster { display: none; } }
</style>
