<script lang="ts">
  import type { Account } from '#lib/domain/types.ts';
  import { accountIconUrl } from '#lib/shared/icon-origins.ts';
  import EntityIcon from './EntityIcon.svelte';
  let { account }: { account: Account | undefined } = $props();
</script>

{#if account}<span class="account-name"><EntityIcon url={accountIconUrl(account.websiteUrl)} label={account.name} /><span>{account.name}</span></span>{/if}
