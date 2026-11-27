<script lang="ts">
  import '../app.css';
  import { untrack } from 'svelte';
  import { onNavigate } from '$app/navigation';
  import { updated } from '$app/state';
  import { toasts } from '#lib/client/toasts.svelte.ts';
  import Toaster from '#lib/components/Toaster.svelte';
  let { children } = $props();

  /**
   * A tab outlives deploys. Once SvelteKit sees a newer build (`version.pollInterval`), a toast offers to reload, and the
   * next move to another section loads the new build as a full page. That move is caught in `onNavigate` rather than
   * `beforeNavigate`, so a dialog with unsaved changes gets to stop it first.
   */
  $effect(() => {
    // Showing a toast reads the shown ones; untracked, so the effect depends on `updated` alone and never on its own write.
    if (updated.current) untrack(() => toasts.info('Reload to use the latest version of the app.', { key: 'update', title: 'Update available', duration: 0, action: { label: 'Reload', run: () => location.reload() } }));
  });
  onNavigate(({ to }) => {
    if (!updated.current || !to) return;
    location.href = to.url.href;
    // As in SvelteKit's own full-page fallback, the client-side navigation never finishes; the page unloads instead.
    return new Promise<never>(() => {});
  });
</script>

{@render children()}
<Toaster />
