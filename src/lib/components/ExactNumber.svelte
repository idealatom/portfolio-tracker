<script lang="ts">
  import { hint } from './hint';
  import { Decimal, detailDecimal } from '#lib/domain/index.ts';
  import { formatQuantity } from './display';
  import RollingNumber from './RollingNumber.svelte';
  /** A number rounded for reading. Hovering shows the value to eight decimals (`detailDecimal`), and copying a selection inside it copies that value; money comes in cents (`centsDecimal`). */
  let { text, exact }: { text: string; exact?: string | null } = $props();
  let element: HTMLSpanElement;
  let detail = $derived(exact ? detailDecimal(exact) : null);
  let rounded = $derived.by(() => {
    if (!detail) return false;
    try { return !new Decimal(text.replace(/[^\d.-]/g, '')).eq(detail); } catch { return true; }
  });

  function copy(event: ClipboardEvent) {
    const selection = window.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    if (!rounded || !event.clipboardData || !range || !element.contains(range.commonAncestorContainer)) return;
    event.clipboardData.setData('text/plain', detail!);
    event.preventDefault();
  }
</script>

<span bind:this={element} class:rounded {@attach hint(rounded ? `Exact: ${formatQuantity(detail)}` : undefined)} oncopy={copy}><RollingNumber {text} value={exact} /></span>

<style>
  .rounded { text-decoration: underline dotted color-mix(in srgb, currentColor 40%, transparent); text-underline-offset: 4px; cursor: help; }
</style>
