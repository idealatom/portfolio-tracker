<script lang="ts">
  import type { Account } from '#lib/domain/types.ts';
  import EntityIcon from './EntityIcon.svelte';
  let { account }: { account: Account | undefined } = $props();
</script>

{#if account}<span class="account-name">{#if account.kind === 'evm' && account.address && !account.websiteUrl}<span class="entity-icon" aria-hidden="true">{account.address.slice(2, 4).toUpperCase()}</span>{:else}<EntityIcon website={account.websiteUrl} label={account.name} />{/if}<span>{account.name}</span></span>{/if}
