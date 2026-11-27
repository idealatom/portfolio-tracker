<script lang="ts">
  import { hint } from './hint';
  import { Decimal } from '#lib/domain/index.ts';
  import { formatQuantity } from './display';
  import RollingNumber from './RollingNumber.svelte';
  /** A number rounded for reading. Hovering shows the exact value, and copying a selection inside it copies the exact value. */
  let { text, exact }: { text: string; exact?: string | null } = $props();
  let element: HTMLSpanElement;
  let rounded = $derived.by(() => {
    if (!exact) return false;
    try { return !new Decimal(text.replace(/[^\d.-]/g, '')).eq(exact); } catch { return true; }
  });
  // Six decimals, or six significant digits below 1, so the hint never shows Decimal's long tail: 30,238.212196, 0.0000123457.
  let hintText = $derived.by(() => {
    if (!rounded) return undefined;
    const value = new Decimal(exact!);
    return `Exact: ${formatQuantity(value.toDecimalPlaces(Math.max(6, 5 - value.e)).toFixed())}`;
  });

  function copy(event: ClipboardEvent) {
    const selection = window.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    if (!rounded || !event.clipboardData || !range || !element.contains(range.commonAncestorContainer)) return;
    event.clipboardData.setData('text/plain', exact!);
    event.preventDefault();
  }
</script>

<span bind:this={element} class:rounded {@attach hint(hintText)} oncopy={copy}><RollingNumber {text} value={exact} /></span>

<style>
  .rounded { text-decoration: underline dotted color-mix(in srgb, currentColor 40%, transparent); text-underline-offset: 4px; cursor: help; }
</style>
