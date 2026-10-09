<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  let { title, onclose, children, wide = false }: { title: string; onclose: () => void; children: Snippet; wide?: boolean } = $props();
  let dialog: HTMLDialogElement;
  onMount(() => { dialog.showModal(); });
</script>

<dialog bind:this={dialog} class:wide oncancel={(event) => { event.preventDefault(); onclose(); }} aria-labelledby="dialog-title">
  <div class="dialog-heading"><h2 id="dialog-title">{title}</h2><button class="icon-button" type="button" onclick={onclose} aria-label="Close dialog">×</button></div>
  {@render children()}
</dialog>
