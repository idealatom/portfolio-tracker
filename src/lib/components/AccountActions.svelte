<script lang="ts">
  import { DropdownMenu } from 'bits-ui';
  import { hint } from './hint';
  import type { Account } from '#lib/domain/types.ts';
  import ActionIcon from './ActionIcon.svelte';
  import type { AccountRow } from './account-rows.ts';
  /**
   * An account card's actions, beside its title: the everyday ones labelled, Archive and Delete as quiet icons.
   * A phone has no room for them beside the title, so there the same actions open from a menu.
   */
  let { row, busy, syncing, onedit, onsync, onarchive, ondelete }: {
    row: AccountRow; busy: boolean; syncing: string | null;
    onedit: (account: Account) => void; onsync: (account: Account) => void;
    onarchive: (account: Account) => void; ondelete: (account: Account) => void;
  } = $props();
  let account = $derived(row.account);
  let syncLabel = $derived(syncing === account.id ? 'Syncing…' : `Sync ${row.provider}`);
  let syncBlocked = $derived(busy || syncing !== null || row.withoutSlot);
  let confirmable = $derived(!row.syncs && account.valuationMode === 'account_total' && !account.archived);
  const confirm = () => onedit({ ...account, totalObservedAt: new Date().toISOString(), stale: false });
</script>

<div class="account-actions">
  <div class="buttons">
    {#if row.syncs && !row.connectLabel}<button class="button secondary small" disabled={syncBlocked} onclick={() => onsync(account)}><ActionIcon name="sync" />{syncLabel}</button>
    {:else if confirmable}<button class="button secondary small" disabled={busy} onclick={confirm}><ActionIcon name="confirm" />Confirm value manually</button>{/if}
    <button class="button secondary small" onclick={() => onedit(account)}><ActionIcon name="edit" />{row.connectLabel ?? 'Edit'}</button>
    <span class="divider" aria-hidden="true"></span>
    <button class="icon-button"disabled={busy} aria-label={account.archived ? 'Restore' : 'Archive'} {@attach hint(account.archived ? 'Restore to the portfolio' : 'Archive: take out of the portfolio, keep the history')} onclick={() => onarchive(account)}><ActionIcon name={account.archived ? 'restore' : 'archive'} size={18} /></button>
    <button class="icon-button danger" aria-label="Delete" {@attach hint('Delete for good')} onclick={() => ondelete(account)}><ActionIcon name="delete" size={18} /></button>
  </div>
  <DropdownMenu.Root>
    <DropdownMenu.Trigger class="icon-button account-menu" aria-label="Account actions" {@attach hint('Actions')}><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="5" cy="12" r="1.7" /><circle cx="12" cy="12" r="1.7" /><circle cx="19" cy="12" r="1.7" /></svg></DropdownMenu.Trigger>
    <!-- No portal: the open modal dialog makes the rest of the page inert, so the menu stays inside it. -->
    <DropdownMenu.Content class="row-menu" align="end" sideOffset={4}>
      {#if row.syncs && !row.connectLabel}<DropdownMenu.Item class="row-menu-item" disabled={syncBlocked} onSelect={() => onsync(account)}><ActionIcon name="sync" />{syncLabel}</DropdownMenu.Item>
      {:else if confirmable}<DropdownMenu.Item class="row-menu-item" disabled={busy} onSelect={confirm}><ActionIcon name="confirm" />Confirm value manually</DropdownMenu.Item>{/if}
      <DropdownMenu.Item class="row-menu-item" onSelect={() => onedit(account)}><ActionIcon name="edit" />{row.connectLabel ?? 'Edit'}</DropdownMenu.Item>
      <DropdownMenu.Separator class="row-menu-separator" />
      <DropdownMenu.Item class="row-menu-item" disabled={busy} onSelect={() => onarchive(account)}><ActionIcon name={account.archived ? 'restore' : 'archive'} />{account.archived ? 'Restore' : 'Archive'}</DropdownMenu.Item>
      <DropdownMenu.Item class="row-menu-item danger" onSelect={() => ondelete(account)}><ActionIcon name="delete" />Delete…</DropdownMenu.Item>
    </DropdownMenu.Content>
  </DropdownMenu.Root>
</div>

<style>
  .buttons { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
  .buttons .button { min-height: 36px; padding: 6px 11px; gap: 6px; }
  .buttons .icon-button { min-width: 36px; height: 36px; }
  .buttons .icon-button.danger { color: var(--red); }
  .buttons .icon-button:disabled { opacity: .5; }
  .divider { width: 1px; height: 22px; margin: 0 4px; background: var(--line); }
  .account-actions :global(.account-menu) { display: none; fill: currentColor; }
  @media (max-width: 700px) {
    .buttons { display: none; }
    .account-actions :global(.account-menu) { display: inline-flex; }
  }
</style>
