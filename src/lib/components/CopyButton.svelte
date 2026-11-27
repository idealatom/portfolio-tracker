<script lang="ts">
  import { hint } from './hint';
  import { toasts } from '#lib/client/toasts.svelte.ts';
  import ActionIcon from './ActionIcon.svelte';
  /** Copies a value such as a wallet address and confirms it with a tick and a notice. */
  let { value, label, notice = 'Copied.', size = 14 }: { value: string; label: string; notice?: string; size?: number } = $props();
  let copied = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function copy(event: MouseEvent) {
    // A copy inside a clickable row copies only.
    event.stopPropagation();
    try {
      await navigator.clipboard.writeText(value);
      copied = true;
      clearTimeout(timer);
      timer = setTimeout(() => copied = false, 1500);
      toasts.success(notice, { key: 'copy' });
    } catch { toasts.error('Copying failed. Select the text and copy it manually.', { key: 'copy' }); }
  }
</script>

<button type="button" class="copy-button" aria-label={label} {@attach hint(copied ? 'Copied' : label)} onclick={copy}><ActionIcon name={copied ? 'confirm' : 'copy'} {size} /></button>

<style>
  .copy-button { display: inline-flex; align-items: center; justify-content: center; flex: none; min-width: 24px; height: 24px; padding: 0; border: 0; border-radius: 5px; background: transparent; color: var(--icon); vertical-align: middle; cursor: pointer; }
  .copy-button:hover { background: var(--hover); color: var(--ink); }
</style>
