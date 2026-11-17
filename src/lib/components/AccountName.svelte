<script lang="ts">
  import type { Account } from '#lib/domain/types.ts';
  import EntityIcon from './EntityIcon.svelte';
  let { account }: { account: Account | undefined } = $props();

  const walletColors = ['#34628f', '#744a96', '#986039', '#28756c', '#a0475b', '#586c35', '#535ba1', '#8c526d', '#306e87', '#806222', '#775348', '#416f4c'];

  function walletColor(address: string): string {
    let hash = 2166136261;
    for (const character of address.toLowerCase()) {
      hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
    }
    return walletColors[(hash >>> 0) % walletColors.length];
  }
</script>

{#if account}
  <span class="account-name">
    {#if account.kind === 'evm' && account.address && !account.websiteUrl}
      <span class="entity-icon wallet-icon" style:background={walletColor(account.address)} aria-hidden="true">{account.address.slice(2, 4).toUpperCase()}</span>
    {:else}
      <EntityIcon website={account.websiteUrl} label={account.name} />
    {/if}
    <span>{account.name}</span>
  </span>
{/if}

<style>
  .wallet-icon { color: white; font-weight: 650; }
</style>
