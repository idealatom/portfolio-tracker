<script lang="ts">
  import type { PortfolioData } from '#lib/domain/types.ts';
  import AssignCountry from './AssignCountry.svelte';
  let { data }: { data: PortfolioData } = $props();
  let open = $state(false);
</script>

<button type="button" class="text-link" onclick={() => open = true}>Assign country</button>
{#if open}<AssignCountry {data} onclose={() => open = false} />{/if}
