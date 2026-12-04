<script lang="ts">
  import { portfolio } from '#lib/client/portfolio.svelte.ts';
  import type { Account, PortfolioData, Position, ValuedItem } from '#lib/domain/types.ts';
  import ActionIcon from './ActionIcon.svelte';
  import type { AccountRow } from './account-rows';
  import { attentionReason, dateTime, estimateMoney, positionName, reviewAction } from './display';

  let { items, data, accounts, open = $bindable(false), busy, onselect, onaccount, oneditaccount, onrefresh, onsync, onconfirm }: {
    items: ValuedItem[]; data: PortfolioData; accounts: AccountRow[]; open?: boolean; busy: boolean;
    onselect: (position: Position) => void; onaccount: (account: Account) => void; oneditaccount: (account: Account) => void;
    onrefresh: () => void; onsync: (account: Account) => void; onconfirm: (account: Account, position?: Position) => void;
  } = $props();

  const connectionErrors = new Set(['binance_not_configured', 'binance_auth', 'binance_read_only_required', 'binance_identity_changed',
    'romanson_auth', 'romanson_not_configured']);
  let missing = $derived(items.filter(item => item.valueUsd === null).length);
  let stale = $derived(items.length - missing);
  type Entry = { item: ValuedItem; name: string; position?: Position; row: AccountRow; action: ReturnType<typeof reviewAction> };
  let groups = $derived.by(() => {
    const positions = new Map(data.positions.map(position => [position.id, position]));
    const instruments = new Map(data.instruments.map(instrument => [instrument.id, instrument]));
    const accountRows = new Map(accounts.map(row => [row.account.id, row]));
    const quotes: Entry[] = [], manual: Entry[] = [];
    const syncs = new Map<string, { row: AccountRow; entries: Entry[] }>();
    for (const item of items) {
      const row = accountRows.get(item.accountId);
      if (!row) continue;
      const position = item.positionId ? positions.get(item.positionId) : undefined;
      const instrument = position?.privateInstrument ?? (position?.instrumentId ? instruments.get(position.instrumentId) : undefined);
      const action = reviewAction(item, position, row.account, instrument);
      const entry = { item, position, name: position ? positionName(position, instrument) : item.name, row, action };
      if (action === 'sync') {
        const group = syncs.get(item.accountId) ?? { row, entries: [] };
        group.entries.push(entry);
        syncs.set(item.accountId, group);
      } else if (action === 'quotes') quotes.push(entry);
      else manual.push(entry);
    }
    return { quotes, manual, syncs: [...syncs.values()] };
  });
</script>

{#snippet entries(rows: Entry[], showAccount: boolean)}
  <ul class="attention-list">
    {#each rows as { item, name, row, position, action } (item.key)}
      <li>
        <div class="affected-item">
          <button class="text-link" onclick={() => position ? onselect(position) : onaccount(row.account)}>{name}</button>
          <small>{showAccount && position ? row.account.name + ' · ' : ''}{attentionReason(item, position)}</small>
        </div>
        <div class="entry-actions">
          <span class="amount">{item.valueUsd === null ? 'Unvalued' : estimateMoney(item.valueUsd, item)}</span>
          {#if action === 'confirm'}
            <button class="button secondary small" disabled={busy} onclick={() => onconfirm(row.account, position)}><ActionIcon name="confirm" />Confirm unchanged</button>
          {:else if action === 'edit'}
            <button class="button secondary small" disabled={busy} onclick={() => position ? onselect(position) : oneditaccount(row.account)}>{position ? 'Review asset' : 'Edit account value'}</button>
          {/if}
        </div>
      </li>
    {/each}
  </ul>
{/snippet}

<details id="valuation-review" class="attention-panel" bind:open>
  <summary><span class="attention-icon" aria-hidden="true">!</span><span>Needs review · {items.length}</span><span class="select-chevron" aria-hidden="true"></span></summary>
  <div class="review-body">
    <p class="impact">
      {#if stale}Net worth includes the last known {stale === 1 ? 'value of 1 item' : `values of ${stale} items`}.{/if}
      {#if missing}{missing === 1 ? '1 item has' : `${missing} items have`} no valuation and {missing === 1 ? 'is' : 'are'} excluded from the total.{/if}
    </p>
    {#if groups.quotes.length}
      <section>
        <div class="review-heading"><h3>Market prices &amp; exchange rates</h3>
          <button class="button secondary small" disabled={busy} onclick={onrefresh}><ActionIcon name="sync" />Refresh prices &amp; rates</button>
        </div>
        {@render entries(groups.quotes, true)}
      </section>
    {/if}
    {#each groups.syncs as { row, entries: balances } (row.account.id)}
      {@const needsSetup = row.account.source === 'debank' && !portfolio.demo && !portfolio.debank}
      {@const needsCredentials = row.problem && connectionErrors.has(row.problem.code)}
      <section aria-label={row.account.name + ' sync'}>
        <div class="review-heading"><h3>{row.account.name} <small>· {row.provider} balances</small></h3>
          {#if needsSetup}
            <a class="button secondary small" href="/settings">View sync setup</a>
          {:else if needsCredentials}
            <button class="button secondary small" disabled={busy} onclick={() => oneditaccount(row.account)}>Edit connection</button>
          {:else if row.withoutSlot}
            <a class="button secondary small" href="/accounts">Manage wallet slots</a>
          {:else}
            <button class="button secondary small" disabled={busy} onclick={() => onsync(row.account)}><ActionIcon name="sync" />{row.status.label === 'Syncing…' ? row.status.label : 'Sync ' + row.provider}</button>
          {/if}
        </div>
        <div class="sync-status" aria-live="polite">
          {#if needsSetup}
            <p>Automatic DeBank sync needs a browser renderer. Settings shows which browser is connected.</p>
          {:else if row.problem || row.waiting || row.putOff || row.withoutSlot}
            <p>{row.status.hint ?? row.status.label}{#if row.retryAfter} Try again after {dateTime(row.retryAfter, data.settings)}.{/if}</p>
          {:else if row.account.unverifiedZeroAt}
            <p>DeBank returned an unconfirmed zero. Sync again to check the balances or compare them with the wallet’s DeBank profile.</p>
          {:else}
            <p>Sync this account to update the balances below.</p>
          {/if}
          {#if row.account.address && row.account.source === 'debank' && (row.problem || row.account.unverifiedZeroAt)}
            <a class="text-link" href={'https://debank.com/profile/' + encodeURIComponent(row.account.address)} target="_blank" rel="noopener noreferrer">Open in DeBank ↗</a>
          {/if}
        </div>
        {@render entries(balances, false)}
      </section>
    {/each}
    {#if groups.manual.length}
      <section>
        <div class="review-heading"><h3>Manual review</h3></div>
        {@render entries(groups.manual, true)}
      </section>
    {/if}
  </div>
</details>

<style>
  .impact { font-size: 13px; color: var(--warning-ink); margin: 0 0 10px; }
  .review-body { padding: 0 14px 12px; }
  section { background: var(--surface); border: 1px solid var(--warning-line); border-radius: 8px; margin-top: 8px; }
  .review-heading, li { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px 12px; }
  .review-heading { padding: 10px 12px; }
  h3 { margin: 0; font-size: 14px; color: var(--ink); overflow-wrap: anywhere; }
  h3 small { color: var(--muted); font-weight: normal; }
  .sync-status p { margin: 0 0 4px; }
  .sync-status { color: var(--muted); margin: 0; padding: 0 12px 8px; font-size: 12px; }
  .attention-list { margin: 0; padding: 0 12px; overflow: visible; max-height: none; }
  .attention-list li { border-top: 1px solid var(--line); padding: 8px 0; }
  .affected-item { min-width: 0; }
  .affected-item .text-link { white-space: normal; text-align: left; overflow-wrap: anywhere; }
  .affected-item small { color: var(--muted); font-size: 12px; }
  .entry-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 12px; }
  .amount { color: var(--ink); font-variant-numeric: tabular-nums; font-size: 13px; }
  @media (max-width: 480px) {
    .review-heading { align-items: flex-start; }
    .entry-actions { justify-content: space-between; }
    .entry-actions:has(button) { width: 100%; }
  }
</style>
