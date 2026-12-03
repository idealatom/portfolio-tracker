<script lang="ts">
  import { untrack } from 'svelte';
  import { portfolio } from '#lib/client/portfolio.svelte.ts';
  import type { Account, PortfolioData } from '#lib/domain/types.ts';
  import type { WalletActivity, WalletActivityCursor } from '#lib/domain/wallet-activity.ts';
  import { evmHistoryNetwork } from '#lib/domain/holding-history.ts';
  import { dateTime, formatQuantity } from './display';
  import ActionIcon from './ActionIcon.svelte';

  let { data, accountId, onaccount }: { data: PortfolioData; accountId?: string; onaccount: (account: Account) => void } = $props();
  let accounts = $derived(new Map(data.accounts.map(account => [account.id, account])));
  let eligible = $derived(data.accounts.filter(account => account.kind === 'evm' && account.source === 'debank' && !account.archived
    && (!accountId || account.id === accountId)));
  let activity = $state<WalletActivity | null>(null);
  let busy = $state(false);
  let error = $state('');
  let limit = $state(5);
  let generation = 0;
  let scope: string | undefined;
  const short = (address: string) => address.slice(0, 6) + '…' + address.slice(-4);
  const networkName = (id: string) => evmHistoryNetwork(id)?.name ?? id;
  const explorer = (id: string) => new URL(evmHistoryNetwork(id)!.explorer).origin;

  async function load(before?: WalletActivityCursor, syncId?: string) {
    const id = ++generation;
    busy = true;
    error = '';
    try {
      const result = syncId ? await portfolio.syncWalletActivity(syncId) : await portfolio.walletActivity(scope, before);
      if (id !== generation) return;
      if (syncId && !scope) {
        const overview = await portfolio.walletActivity();
        if (id === generation) activity = overview;
      } else if (before && activity) {
        const seen = new Set(activity.events.map(event => event.chainId + event.txHash));
        const extra = result.events.filter(event => !seen.has(event.chainId + event.txHash));
        activity = { ...result, events: [...activity.events, ...extra] };
        limit += 15;
      } else activity = result;
    } catch (cause) {
      if (id === generation) error = cause instanceof Error ? cause.message : 'Could not load wallet transfers.';
    } finally {
      if (id === generation) busy = false;
    }
  }

  $effect(() => {
    const next = accountId;
    const hasWallet = data.accounts.some(account => account.kind === 'evm' && (!next || account.id === next));
    portfolio.lastRefresh?.finishedAt;
    untrack(() => {
      if (scope !== next || !hasWallet) { activity = null; limit = 5; error = ''; }
      scope = next;
      if (hasWallet) void load();
    });
    return () => { generation++; };
  });

  function earlier() {
    if (!activity) return;
    if (limit < activity.events.length) limit += 15;
    else if (activity.nextBefore) void load(activity.nextBefore);
  }
</script>

{#snippet party(id: string | undefined, address: string, chain: string)}
  {@const account = id ? accounts.get(id) : undefined}
  {#if account && id === accountId}<span title={address}>{account.name}</span>
  {:else if account}<button class="party" onclick={() => onaccount(account)} title={address}>{account.name}</button>
  {:else}<a class="external" href={explorer(chain) + '/address/' + address} target="_blank" rel="noopener noreferrer" title={address}>{short(address)}</a>{/if}
{/snippet}

{#if eligible.length || activity?.events.length || activity?.scans.length || (error && accountId)}
  <section class="wallet-activity" aria-label="Wallet transfers" aria-busy={busy}>
    <div class="title">
      <div><h3>Wallet transfers</h3><p>Tracked ERC-20 assets on Ethereum and Optimism</p></div>
      {#if accountId && eligible.length}
        <button class="button secondary small" disabled={busy || !portfolio.online || portfolio.demo} onclick={() => load(undefined, accountId)}><ActionIcon name="sync" size={13} />Check now</button>
      {/if}
    </div>
    {#if error}
      <p role="alert">{error} <button class="text-link" disabled={busy} onclick={() => load()}>Reload transfers</button></p>
    {/if}
    {#if activity?.events.length}
      <ul aria-label="Transactions" class="events">
        {#each activity.events.slice(0, limit) as event (event.chainId + event.txHash)}
          <li>
            <div class="stamp"><time datetime={event.at}>{dateTime(event.at, data.settings)}</time><a class="text-link" href={explorer(event.chainId) + '/tx/' + event.txHash} target="_blank" rel="noopener noreferrer" title={event.txHash}>{networkName(event.chainId)} ↗</a></div>
            {#each event.movements as movement (movement.logIndex)}
              <div class="movement">
                <div class="route">{@render party(movement.fromAccountId, movement.from, event.chainId)} <span class="arrow" aria-label="to">→</span> {@render party(movement.toAccountId, movement.to, event.chainId)}</div>
                <strong>{movement.quantity === null ? movement.rawQuantity + ' base units' : formatQuantity(movement.quantity)} <a class="token" href={explorer(event.chainId) + '/token/' + movement.tokenId} target="_blank" rel="noopener noreferrer" title={'Token contract ' + movement.tokenId}>{movement.symbol || short(movement.tokenId)}</a></strong>
              </div>
            {/each}
          </li>
        {/each}
      </ul>
      {#if activity.nextBefore || limit < activity.events.length}<button class="text-link" disabled={busy} onclick={earlier}>Show earlier transfers</button>{/if}
    {:else if busy && !activity}<p role="status">Loading transfers…</p>
    {:else if !error}
      <p>{activity?.scans.some(scan => scan.completeThrough) ? 'No transfers found in the checked period.' : 'No transfers recorded yet.'}</p>
    {/if}
    {#if activity}
      {@const completed = activity.scans.filter(scan => scan.completeThrough)}
      {#if activity.scans.length}
        <details class="coverage">
          <summary>Scan coverage{activity.scans.some(scan => scan.error) ? ' · needs attention' : activity.scans.some(scan => scan.pending) ? ' · in progress' : ''}</summary>
          {#each activity.scans as scan (scan.accountId + scan.chainId)}
            <div><span>{accountId ? '' : (accounts.get(scan.accountId)?.name ?? 'Wallet') + ' · '}{networkName(scan.chainId)}</span>
              <span>{scan.error ?? (scan.pending ? 'More transfers to check' : scan.completeThrough ? 'Checked through ' + dateTime(scan.completeThrough, data.settings) : 'Awaiting first check')}</span>
              {#if scan.error && !accountId && eligible.some(a => a.id === scan.accountId)}<button class="text-link" disabled={busy || !portfolio.online || portfolio.demo} onclick={() => load(undefined, scan.accountId)}>Retry wallet</button>{/if}
            </div>
          {/each}
        </details>
      {/if}
      {#if eligible.length && !completed.length}<p class="initial">{portfolio.demo ? 'The demo shows saved transfers. Checking the blockchain requires the running server.' : 'Wallet sync checks the last 30 days on its first scan.'}</p>{/if}
    {/if}
  </section>
{/if}

<style>
  .wallet-activity { display: grid; gap: 10px; margin: 12px 0 16px; padding: 14px 16px; border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); font-size: 13px; }
  .title, .stamp, .movement { display: flex; justify-content: space-between; align-items: baseline; flex-wrap: wrap; gap: 4px 12px; }
  h3 { font-size: 15px; font-weight: 650; margin: 0; }
  p, .stamp, .coverage { margin: 0; font-size: 12px; line-height: 1.5; color: var(--muted); }
  .events { margin: 0; padding: 0; list-style: none; }
  li { padding: 8px 0; border-top: 1px solid var(--line); }
  li:last-child { padding-bottom: 0; }
  .movement { padding-top: 3px; }
  .route { display: flex; align-items: baseline; flex-wrap: wrap; gap: 0 7px; min-width: 0; overflow-wrap: anywhere; }
  .party { color: var(--accent-dark); background: none; border: none; padding: 0; font: inherit; text-align: left; }
  .route a { text-decoration: none; }
  .route a:hover, .party:hover { text-decoration: underline; }
  .route .external { color: var(--muted); font-family: var(--mono, monospace); font-size: 12px; }
  .arrow { color: var(--muted); }
  .token { color: inherit; text-decoration: underline dotted var(--icon); text-underline-offset: 3px; }
  .token:hover { text-decoration: underline; }
  strong { font-size: 14px; font-weight: 600; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
  summary { cursor: pointer; }
  .coverage > div { display: flex; flex-wrap: wrap; gap: 0 9px; padding: 2px 0; }
  .coverage span:first-child { color: var(--ink); font-weight: 550; }
  .initial { font-size: 11px; }
  button.text-link { justify-self: start; }
  @media (max-width: 600px) { .wallet-activity { padding: 12px; } .movement { flex-direction: column-reverse; gap: 0; align-items: start; padding: 4px 0; } }
</style>
