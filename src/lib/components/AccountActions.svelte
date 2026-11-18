<script lang="ts">
  import type { Account } from '#lib/domain/types.ts';
  import ActionIcon from './ActionIcon.svelte';
  import type { AccountRow } from './account-rows.ts';
  /** An account card's actions, beside its title: the everyday ones labelled, Archive and Delete as quiet icons. */
  let { row, busy, syncing, onedit, onsync, onsyncchange, onarchive, ondelete }: {
    row: AccountRow; busy: boolean; syncing: string | null;
    onedit: (account: Account) => void; onsync: (account: Account) => void; onsyncchange: (account: Account) => void;
    onarchive: (account: Account) => void; ondelete: (account: Account) => void;
  } = $props();
  let account = $derived(row.account);
</script>

<div class="account-actions">
  {#if row.syncs}<button class="button secondary small" disabled={busy || syncing !== null || row.withoutSlot} onclick={() => onsync(account)}><ActionIcon name="sync" />{syncing === account.id ? 'Syncing…' : `Sync ${row.provider}`}</button>
  {:else if account.kind === 'evm' && account.source === 'manual' && !account.archived}<button class="button secondary small" disabled={busy} onclick={() => onedit({ ...account, totalObservedAt: new Date().toISOString(), stale: false })}><ActionIcon name="confirm" />Confirm value manually</button>{/if}
  {#if (account.source === 'debank' || account.source === 'binance') && !account.archived}<button class="button secondary small" disabled={busy} onclick={() => onsyncchange(account)}><ActionIcon name={account.syncPaused ? 'resume' : 'pause'} />{account.syncPaused ? 'Resume sync' : 'Pause sync'}</button>{/if}
  <button class="button secondary small" onclick={() => onedit(account)}><ActionIcon name="edit" />Edit</button>
  <span class="divider" aria-hidden="true"></span>
  <button class="icon-button archive" disabled={busy} aria-label={account.archived ? 'Restore' : 'Archive'} title={account.archived ? 'Restore to the portfolio' : 'Archive: take out of the portfolio, keep the history'} onclick={() => onarchive(account)}><ActionIcon name={account.archived ? 'restore' : 'archive'} size={18} /></button>
  <button class="icon-button danger" aria-label="Delete" title="Delete for good" onclick={() => ondelete(account)}><ActionIcon name="delete" size={18} /></button>
</div>

<style>
  .account-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
  .account-actions .button { min-height: 36px; padding: 6px 11px; gap: 6px; }
  .account-actions .icon-button { min-width: 36px; height: 36px; }
  .account-actions .icon-button.danger { color: var(--red); }
  .account-actions .icon-button:disabled { opacity: .5; }
  .divider { width: 1px; height: 22px; margin: 0 4px; background: var(--line); }
  /* Phones keep 44px touch targets; the row sits under the title there. */
  @media (max-width: 700px) {
    .account-actions .button { min-height: 44px; }
    .account-actions .icon-button { min-width: 44px; height: 44px; }
    .divider { display: none; }
    .archive { margin-left: auto; }
  }
</style>
