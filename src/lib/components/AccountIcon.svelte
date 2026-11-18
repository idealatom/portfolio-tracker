<script lang="ts">
  import type { Account } from '#lib/domain/types.ts';
  import { walletIcon } from './display';
  import EntityIcon from './EntityIcon.svelte';
  import { tokenIcons } from './icons';

  /** An account's logo, chosen the same way for every type: its website's icon, else Bitcoin's mark or a wallet's address chip, else initials. */
  let { account }: { account: Account } = $props();
</script>

<EntityIcon website={account.websiteUrl} label={account.name} logo={account.kind === 'bitcoin' ? tokenIcons.bitcoin : null} fallback={account.kind === 'evm' ? walletIcon(account.address) : null} />
