<script lang="ts">
  import { portfolio } from '#lib/client/portfolio.svelte.ts';
  import { isUnichainClaim } from '#lib/domain/bridge-settlement.ts';
  import type { Account, Instrument, PortfolioData, Position } from '#lib/domain/types.ts';
  import { dateTime } from './display';

  let { position, account, instrument, data }: { position: Position; account?: Account; instrument?: Instrument; data: PortfolioData } = $props();
  let receipt = $derived(data.observations.find(row => row.id === position.observationId && row.positionId === position.id && row.bridgeSettlement));
  let open = $state(false);
  let input = $state('');
  let preview = $state<Awaited<ReturnType<typeof portfolio.previewBridgeSettlement>> | null>(null);
  let error = $state('');
  let pending = $state(false);
  async function check() {
    pending = true; preview = null; error = '';
    try { preview = await portfolio.previewBridgeSettlement(position.id, input.trim()); }
    catch (cause) { error = cause instanceof Error ? cause.message : 'Could not verify the withdrawal.'; }
    finally { pending = false; }
  }
  async function reconcile() {
    if (!preview) return;
    pending = true; error = '';
    try { await portfolio.mutate('settle_bridge_claim', { positionId: position.id, transactionHash: preview.evidence.transactionHash }); }
    catch (cause) { error = cause instanceof Error ? cause.message : 'Could not reconcile the claim.'; }
    finally { pending = false; }
  }
</script>

{#if receipt?.bridgeSettlement}
  <section class="settlement">
    <h3>Bridge withdrawal settled</h3>
    <p>Unichain Bridge paid {receipt.bridgeSettlement.paidQuantity} {instrument?.symbol} on {dateTime(receipt.observedAt, data.settings)}. This claim is closed.</p>
    {#if receipt.bridgeSettlement.initiationTransactionHash}
      <a href={'https://unichain.blockscout.com/tx/' + receipt.bridgeSettlement.initiationTransactionHash} target="_blank" rel="noreferrer">Auto-verified Unichain withdrawal ↗</a> ·
    {/if}
    <a href={'https://etherscan.io/tx/' + receipt.bridgeSettlement.transactionHash} target="_blank" rel="noreferrer">View Ethereum receipt ↗</a>
  </section>
{:else if isUnichainClaim(position, account, instrument)}
  <section class="settlement">
    <h3>Unichain Bridge withdrawal</h3>
    <p>Sync checks Unichain and Ethereum for a matching payout. If the transfer remains unresolved, you can verify its Ethereum receipt here.</p>
    {#if !open}
      <button type="button" class="button secondary small" onclick={() => open = true}>Review withdrawal</button>
    {:else}
      <form onsubmit={event => { event.preventDefault(); void check(); }}>
        <label>Ethereum payout transaction hash<input placeholder="0x…" bind:value={input} oninput={() => { preview = null; error = ''; }} required disabled={pending} /></label>
        {#if preview}
          <p>Verified payout of <strong>{preview.evidence.paidQuantity} {instrument?.symbol}</strong> on {dateTime(preview.observedAt, data.settings)}. Confirm this is the full withdrawal for the recorded {preview.evidence.previousQuantity} {instrument?.symbol} claim.</p>
          <a href={'https://etherscan.io/tx/' + preview.evidence.transactionHash} target="_blank" rel="noreferrer">View receipt ↗</a>
        {/if}
        {#if error}<p class="form-error" role="alert">{error}</p>{/if}
        <div class="actions">
          <button class="button text small" type="button" disabled={pending} onclick={() => { open = false; preview = null; error = ''; }}>Cancel</button>
          {#if preview}
            <button class="button primary small" type="button" disabled={pending} onclick={reconcile}>Close paid claim</button>
          {:else}
            <button class="button primary small" disabled={pending || portfolio.demo || !input.trim()}>{pending ? 'Checking…' : 'Verify receipt'}</button>
          {/if}
        </div>
        {#if portfolio.demo}<p>Receipt verification requires the running server.</p>{/if}
      </form>
    {/if}
  </section>
{/if}

<style>
  .settlement { border: 1px solid var(--line); border-radius: var(--radius); padding: 16px; margin: 0 0 14px; overflow-wrap: anywhere; }
  h3 { font-size: 14px; }
  p, a { font-size: 13px; line-height: 1.5; }
  p { color: var(--muted); margin: 5px 0 10px; }
  form, label { display: grid; gap: 8px; }
  label { font-size: 12px; }
  input { width: 100%; }
  .actions { display: flex; flex-wrap: wrap; gap: 6px; justify-content: end; }
</style>
