<script lang="ts">
  import type { Account } from '#lib/domain/types.ts';
  import { walletIcon } from './display';
  import EntityIcon from './EntityIcon.svelte';
  let { account }: { account: Account | undefined } = $props();
</script>

{#if account}<span class="account-name"><EntityIcon website={account.websiteUrl} label={account.name} fallback={account.kind === 'evm' ? walletIcon(account.address) : null} /><span>{account.name}</span></span>{/if}
