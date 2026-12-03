<script lang="ts">
  import type { TokenTransfer } from '#lib/domain/types.ts';
  import { evmHistoryNetwork, type HoldingHistoryPoint } from '#lib/domain/holding-history.ts';
  import { portfolio } from '#lib/client/portfolio.svelte.ts';
  import { formatQuantity } from './display';

  let { points, unit, positionId, onsave }: {
    points: HoldingHistoryPoint[]; unit: string; positionId: string; onsave?: (points: HoldingHistoryPoint[]) => void;
  } = $props();
  let rows = $derived([...points].reverse().flatMap(point => (point.transfers ?? []).map(transfer => ({ at: point.at, transfer }))));
  let limit = $state(3);
  let editing = $state<TokenTransfer | null>(null);
  let label = $state(''), relatedHash = $state(''), relatedChain = $state('1'), error = $state(''), saving = $state(false);
  const stamp = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC', hourCycle: 'h23' });
  const short = (hash: string) => hash.slice(0, 7) + '…' + hash.slice(-5);
  const explorer = (chain: string) => new URL(evmHistoryNetwork(chain)!.explorer).origin;
  let accounts = $derived(new Map(portfolio.data?.accounts.filter(a => a.kind === 'evm' && a.address).map(a => [a.address!.toLowerCase(), a.name])));
  function edit(transfer: TokenTransfer) {
    editing = transfer; label = transfer.ownerNote?.label ?? '';
    relatedHash = transfer.ownerNote?.relatedHash ?? ''; relatedChain = transfer.ownerNote?.relatedChainId ?? transfer.chainId; error = '';
  }
  async function save(at: string, transfer: TokenTransfer, clear = false) {
    if (saving || !onsave) return;
    saving = true; error = '';
    try {
      const note = clear ? null : { label: label.trim(), ...(relatedHash.trim() ? { relatedChainId: relatedChain, relatedHash: relatedHash.trim().toLowerCase() } : {}) };
      const saved = await portfolio.annotateTransfer(positionId, at, transfer, note);
      editing = null; onsave(saved.points);
    } catch (cause) { error = cause instanceof Error ? cause.message : 'Could not save the note.'; }
    finally { saving = false; }
  }
</script>

{#if rows.length}
  <section aria-label="Token transfers" class="movements">
    <div class="heading"><h4>Token transfers</h4><span>{rows.length} on-chain</span></div>
    <ul>
      {#each rows.slice(0, limit) as {at, transfer} (transfer.chainId + transfer.transactionHash + transfer.logIndex)}
        {@const base = explorer(transfer.chainId)}
        {@const tracked = accounts.get(transfer.counterparty.toLowerCase())}
        <li>
          <div class="top"><strong class:incoming={transfer.direction === 'received'}>{transfer.direction === 'sent' ? 'Sent' : transfer.direction === 'self' ? 'Self-transfer' : 'Received'} {formatQuantity(transfer.quantity)} {unit}</strong>
            <time datetime={at}>{stamp.format(new Date(at))} UTC</time></div>
          <div class="route"><span>{transfer.direction === 'received' ? 'From' : 'To'}</span>
            <a class="text-link" href={base + '/address/' + transfer.counterparty + '?tab=token_transfers'} target="_blank" rel="noopener noreferrer" title={transfer.counterparty}>{tracked ? tracked + ' · ' : ''}{short(transfer.counterparty)} ↗</a>
            {#if tracked}<span class="source">Portfolio address</span>{/if}
          </div>
          <div class="links"><a class="text-link" href={base + '/tx/' + transfer.transactionHash} target="_blank" rel="noopener noreferrer" title={transfer.transactionHash}>{evmHistoryNetwork(transfer.chainId)?.name} transaction {short(transfer.transactionHash)} ↗</a>
            {#if onsave && editing !== transfer}<button class="text-link" onclick={() => edit(transfer)}>{transfer.ownerNote ? 'Edit note' : 'Add transfer note'}</button>{/if}
          </div>
          {#if transfer.ownerNote}
            <div class="attribution"><span class="source">Owner note</span> {transfer.ownerNote.label}
              {#if transfer.ownerNote.relatedHash && transfer.ownerNote.relatedChainId}
                <a class="text-link" href={explorer(transfer.ownerNote.relatedChainId) + '/tx/' + transfer.ownerNote.relatedHash} target="_blank" rel="noopener noreferrer">Related {evmHistoryNetwork(transfer.ownerNote.relatedChainId)?.name} transaction ↗</a>
              {/if}
            </div>
          {/if}
          {#if editing === transfer}
            <form onsubmit={event => { event.preventDefault(); void save(at, transfer); }}>
              <label>Transfer note<input bind:value={label} maxlength="120" required placeholder="e.g. Deposit to my exchange account" /></label>
              <div class="fields"><label>Related network<select bind:value={relatedChain}><option value="1">Ethereum</option><option value="10">Optimism</option></select></label>
              <label>Related transaction (optional)<input bind:value={relatedHash} pattern={'0x[0-9a-fA-F]{64}'} placeholder="0x…" /></label></div>
              <p>A note records your attribution. Exchange trades and withdrawals need a matching exchange record.</p>
              {#if error}<p role="alert">{error}</p>{/if}
              <div class="actions">{#if transfer.ownerNote}<button type="button" class="button text small" disabled={saving} onclick={() => save(at,transfer,true)}>Remove note</button>{/if}
                <button type="button" class="button text small" disabled={saving} onclick={() => editing = null}>Cancel</button><button class="button primary small" disabled={saving || !label.trim()}>Save note</button>
              </div>
            </form>
          {/if}
        </li>
      {/each}
    </ul>
    {#if rows.length > limit}<button class="text-link" onclick={() => limit += 20}>Show older transfers ({rows.length - limit})</button>{/if}
    <p>Open a counterparty address to follow the next transfer. A withdrawal from an exchange requires a matching exchange record.</p>
  </section>
{/if}

<style>
  .movements { margin-top: 14px; border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; background: var(--surface); }
  .heading, .top, .links, .route, .actions { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 10px; }
  .heading, .top { justify-content: space-between; }
  h4, strong { font-size: 13px; font-weight: 650; color: var(--ink); }
  .heading span, time, p, .source { color: var(--muted); font-size: 11px; }
  ul { list-style: none; margin: 4px 0; padding: 0; }
  li { display: grid; gap: 4px; padding: 9px 0; border-top: 1px solid var(--line); font-size: 12px; }
  .incoming { color: var(--accent-dark); }
  .route span:first-child { color: var(--muted); }
  .source { font-weight: 550; }
  .attribution { border-left: 2px solid var(--line); padding-left: 7px; overflow-wrap: anywhere; }
  .attribution a { display: block; }
  form { padding: 10px; background: var(--fill); border-radius: 8px; display: grid; gap: 8px; }
  .fields { display: flex; gap: 8px; flex-wrap: wrap; }
  .fields label { flex: 1 1 130px; }
  input, select, label { min-width: 0; }
  .actions { justify-content: flex-end; }
  p { line-height: 1.5; }
</style>
