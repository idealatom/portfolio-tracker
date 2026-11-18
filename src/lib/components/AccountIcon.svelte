<script lang="ts">
  import type { Account } from '#lib/domain/types.ts';
  import { walletIcon } from './display';
  import EntityIcon from './EntityIcon.svelte';
  import { tokenIcons } from './icons';

  const bitcoinIcon = `data:image/svg+xml,${encodeURIComponent(tokenIcons.bitcoin)}`;
  /** An account's logo: Bitcoin's mark, the chosen website's icon, or a wallet's address chip. */
  let { account }: { account: Account } = $props();
</script>

{#if account.kind === 'bitcoin'}
  <span class="entity-icon" aria-hidden="true"><img src={bitcoinIcon} alt="" /></span>
{:else}
  <EntityIcon website={account.websiteUrl} label={account.name} fallback={account.kind === 'evm' ? walletIcon(account.address) : null} />
{/if}
