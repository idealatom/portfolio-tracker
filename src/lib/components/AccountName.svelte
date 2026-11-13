<script lang="ts">
  import type { Account } from '#lib/domain/types.ts';
  import EntityIcon from './EntityIcon.svelte';
  let { account }: { account: Account | undefined } = $props();
</script>

{#if account}<span class="account-name"><EntityIcon website={account.websiteUrl} label={account.name} /><span>{account.name}</span></span>{/if}
