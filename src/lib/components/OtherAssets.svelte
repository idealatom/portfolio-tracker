<script lang="ts">
  import type { PortfolioData, PortfolioValuation, Position } from '#lib/domain/types.ts';
  import { Decimal, formatMoney } from '#lib/domain/index.ts';
  import { compareAmounts, estimateMoney } from './display';
  import { countryName } from '#lib/domain/countries.ts';
  import AssetIcon from './AssetIcon.svelte';

  let { data, valuation, onselect }: {
    data: PortfolioData;
    valuation: PortfolioValuation;
    onselect: (position: Position) => void;
  } = $props();

  let accounts = $derived(new Map(data.accounts.filter(account => !account.archived).map(account => [account.id, account])));
  let items = $derived(new Map(valuation.items.filter(item => item.positionId).map(item => [item.positionId, item])));
  let rows = $derived(data.positions
    .filter(position => position.assetType === 'other' && !position.closed && accounts.has(position.accountId))
    .map(position => ({ position, item: items.get(position.id) }))
    .sort((a, b) => compareAmounts(a.item?.valueUsd, b.item?.valueUsd, true) || a.position.name.localeCompare(b.position.name)));
</script>

{#if rows.length}
  <ul class="other-assets" aria-label="Other assets">
    {#each rows as { position, item } (position.id)}
      {@const country = countryName(position.countryCode ?? accounts.get(position.accountId)?.countryCode)}
      {@const units = position.quantity}
      {@const unitPrice = position.manualUnitPrice}
      <li>
        <button onclick={() => onselect(position)}>
          <AssetIcon {position} instrument={position.privateInstrument ?? data.instruments.find(i => i.id === position.instrumentId)} />
          <span class="description">
            <strong>{position.name}</strong>
            {#if position.note}<span class="note">{position.note}</span>{/if}
            <small>{[accounts.get(position.accountId)?.name, country].filter(Boolean).join(' · ')}</small>
          </span>
          <span class="amount">
            <strong>{estimateMoney(item?.valueUsd ?? null, item)}</strong>
            {#if position.valuationMode === 'manual_price' && units !== null && unitPrice !== null}
              <small>{new Decimal(units).toFixed()} × {formatMoney(unitPrice, position.currency)}</small>
            {:else if position.valuationMode === 'manual_total' && position.manualTotalValue !== null && (position.currency !== 'USD' || item?.valueUsd == null)}
              <small>{formatMoney(position.manualTotalValue, position.currency)}</small>
            {/if}
            {#if position.direction === 'liability'}<small>Liability</small>{/if}
          </span>
        </button>
      </li>
    {/each}
  </ul>
{:else}
  <div class="empty-state"><h2>No other assets yet</h2><p>Add a home, vehicle or another possession and enter its estimated value.</p></div>
{/if}

<style>
  .other-assets { list-style: none; padding: 0; margin: 0; background: var(--surface); border: 1px solid var(--line); border-radius: 12px; }
  li + li { border-top: 1px solid var(--line); }
  button { width: 100%; display: flex; align-items: center; gap: 12px; padding: 16px; text-align: left; border: 0; border-radius: 10px; background: transparent; color: var(--ink); }
  button:hover { background: var(--fill); }
  .description, .amount { display: grid; gap: 4px; min-width: 0; overflow-wrap: anywhere; }
  .amount { margin-left: auto; text-align: right; font-variant-numeric: tabular-nums; }
  .note, small { color: var(--muted); }
  .note { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
