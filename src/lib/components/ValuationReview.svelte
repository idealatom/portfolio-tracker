<script lang="ts">
  import { portfolio } from '#lib/client/portfolio.svelte.ts';
  import type { Account, PortfolioData, Position, ValuedItem } from '#lib/domain/types.ts';
  import ActionIcon from './ActionIcon.svelte';
  import { refreshProblemMessage } from '#lib/shared/refresh-errors.ts';
  import type { AccountRow } from './account-rows';
  import { dateTime, estimateMoney, positionName, reviewAction, staleSubject } from './display';

  let { items, data, accounts, open = $bindable(false), busy, onselect, oneditposition, onaccount, oneditaccount, onrefresh, onsync, onconfirm }: {
    items: ValuedItem[]; data: PortfolioData; accounts: AccountRow[]; open?: boolean; busy: boolean;
    onselect: (position: Position) => void; oneditposition: (position: Position) => void; onaccount: (account: Account) => void; oneditaccount: (account: Account) => void;
    onrefresh: () => void; onsync: (account: Account) => void; onconfirm: (account: Account, position?: Position) => void;
  } = $props();

  const connectionErrors = new Set(['binance_not_configured', 'binance_auth', 'binance_read_only_required', 'binance_identity_changed',
    'romanson_auth', 'romanson_not_configured']);
  const syncProblems: Record<string, string> = {
    zero_unverified: 'Balance unverified',
    onchain_balances_confirmed: 'Partial balance',
    bridge_payout_confirmed: 'Partial balance',
    bridge_claim_unverified: 'Payout unverified',
    source_stale: 'Outdated source',
    details_incomplete: 'Partial balance'
  };
  function lastCheck(item: ValuedItem, position?: Position) {
    if (item.kind === 'unallocated' && item.valueUsd === null) return { label: 'Awaiting balance', at: null };
    if (item.fxRate === null && item.currency !== 'USD' && item.valueUsd === null) return { label: `Missing ${item.currency} exchange rate`, at: null };
    if (item.priceKind === 'missing' && item.valueUsd === null && position) return { label: 'Price missing', at: null };
    const subject = staleSubject(item, position);
    if (item.valueUsd === null && subject === 'value') return { label: 'Value missing', at: null };
    switch (subject) {
      case 'amount': return { label: item.observedAt ? 'Balance as of' : 'Awaiting balance', at: item.observedAt };
      case 'price': return { label: item.priceObservedAt ? 'Price as of' : 'Price missing', at: item.priceObservedAt };
      case 'fx': return { label: item.fxObservedAt ? 'FX rate as of' : 'FX rate missing', at: item.fxObservedAt };
      case 'value': return { label: item.priceObservedAt || item.observedAt ? 'Confirmed' : 'Unconfirmed', at: item.priceObservedAt ?? item.observedAt };
    }
  }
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
  <ul class="review-list">
    {#each rows as { item, name, row, position, action } (item.key)}
      {@const check = lastCheck(item, position)}
      <li>
        <div class="review-value">
          <button class="text-link" onclick={() => position ? onselect(position) : onaccount(row.account)}>{name}</button>
          <small>
            {#if showAccount && position}{row.account.name} · {/if}
            {#if check.at}{check.label} <time datetime={check.at}>{dateTime(check.at, data.settings)}</time>
            {:else}{check.label}{/if}
          </small>
        </div>
        <div class="review-actions">
          <span class="amount">{item.valueUsd === null ? 'Unvalued' : estimateMoney(item.valueUsd, item)}</span>
          {#if action === 'confirm'}
            <button class="button secondary small" disabled={busy} onclick={() => onconfirm(row.account, position)}><ActionIcon name="confirm" />Confirm</button>
          {:else if action === 'edit'}
            <button class="button secondary small" disabled={busy} onclick={() => position ? oneditposition(position) : oneditaccount(row.account)}>{position ? 'Edit value' : 'Edit account'}</button>
          {/if}
        </div>
      </li>
    {/each}
  </ul>
{/snippet}

<details id="valuation-review" class="attention-panel" bind:open>
  <summary><span class="attention-icon" aria-hidden="true">!</span><span>Needs review · {items.length}</span><span class="select-chevron" aria-hidden="true"></span></summary>
  <div class="review-body">
    {#if groups.quotes.length}
      <section>
        <div class="review-heading">
          <div><h3>Prices &amp; rates</h3><small>Hourly</small></div>
          <button class="button secondary small" disabled={busy} onclick={onrefresh}><ActionIcon name="sync" />Refresh prices &amp; rates</button>
        </div>
        {@render entries(groups.quotes, true)}
      </section>
    {/if}
    {#each groups.syncs as { row, entries: balances } (row.account.id)}
      {@const needsSetup = row.account.source === 'debank' && !portfolio.demo && !portfolio.debank}
      {@const needsCredentials = row.problem && connectionErrors.has(row.problem.code)}
      {@const daily = row.account.source === 'debank' || row.account.source === 'bitcoin'}
      {@const status = needsSetup ? 'Setup required' : needsCredentials ? 'Connection needs attention'
        : row.withoutSlot || row.putOff ? row.status.label : row.waiting ? 'Waiting to sync'
        : row.problem ? syncProblems[row.problem.code] ?? row.status.label
        : row.account.unverifiedZeroAt ? 'Balance unverified' : null}
      <section aria-label={row.account.name + ' sync'}>
        <div class="review-heading">
          <div><h3>{row.account.name}</h3><small>{row.provider} · {daily ? 'Daily' : 'Hourly'}</small></div>
          {#if needsSetup}
            <a class="button secondary small" href="/settings">Sync settings</a>
          {:else if needsCredentials}
            <button class="button secondary small" disabled={busy} onclick={() => oneditaccount(row.account)}>Edit connection</button>
          {:else if row.withoutSlot}
            <a class="button secondary small" href="/accounts">Manage wallets</a>
          {:else}
            <button class="button secondary small" disabled={busy} onclick={() => onsync(row.account)}><ActionIcon name="sync" />{row.status.label === 'Syncing…' ? row.status.label : 'Sync ' + row.provider}</button>
          {/if}
        </div>
        {#if status}
          <details class="review-status" aria-live="polite">
            <summary>{status}{#if row.retryAfter} · <time datetime={row.retryAfter}>After {dateTime(row.retryAfter, data.settings)}</time>{/if}</summary>
            <p>{needsSetup ? 'DeBank needs a browser renderer.' : (row.waiting ? refreshProblemMessage(row.waiting) : row.status.hint) ?? (row.account.unverifiedZeroAt ? 'DeBank could not verify the wallet total.' : row.status.label)}</p>
            {#if row.account.address && row.account.source === 'debank' && !needsSetup}
              <a class="text-link" href={'https://debank.com/profile/' + encodeURIComponent(row.account.address)} target="_blank" rel="noopener noreferrer">Open in DeBank ↗</a>
            {/if}
          </details>
        {/if}
        {@render entries(balances, false)}
      </section>
    {/each}
    {#if groups.manual.length}
      <section>
        <div class="review-heading"><h3>Manual values</h3></div>
        {@render entries(groups.manual, true)}
      </section>
    {/if}
  </div>
</details>

<style>
  .review-body { display: grid; gap: 6px; padding: 0 12px 12px; }
  section { background: var(--surface); border: 1px solid var(--line); border-radius: 8px; min-width: 0; }
  .review-heading, li { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 6px 10px; }
  .review-heading { padding: 7px 10px; }
  h3 { margin: 0; font-size: 13px; overflow-wrap: anywhere; }
  small { display: block; color: var(--muted); font-size: 12px; }
  .review-status { margin: 0 10px 6px; font-size: 12px; color: var(--muted); }
  .review-status summary { display: list-item; cursor: pointer; color: var(--warning-ink); min-height: 0; padding: 0; list-style: revert; }
  .review-status summary::after { content: '›'; display: inline-block; margin-inline-start: 5px; }
  .review-status[open] summary::after { transform: rotate(90deg); }
  .review-status p { margin: 3px 0; }
  .review-list { margin: 0; padding: 0 10px; list-style: none; }
  li { border-top: 1px solid var(--line); padding: 6px 0; }
  .review-value .text-link { white-space: normal; text-align: left; overflow-wrap: anywhere; }
  .review-actions { display: flex; align-items: center; justify-content: end; gap: 8px; }
  .amount { font-size: 13px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  @media (max-width: 480px) {
    .review-actions:has(button) { flex-direction: column; align-items: end; gap: 2px; }
  }
</style>
