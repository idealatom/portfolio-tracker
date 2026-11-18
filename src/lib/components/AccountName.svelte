<script lang="ts">
  import type { Account } from '#lib/domain/types.ts';
  import AccountIcon from './AccountIcon.svelte';
  let { account }: { account: Account | undefined } = $props();
</script>

{#if account}
  <span class="account-name"><AccountIcon {account} /><span>{account.name}</span></span>
{/if}
