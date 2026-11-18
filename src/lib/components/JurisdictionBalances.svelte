<script lang="ts">
  import type { PortfolioData, PortfolioValuation } from '#lib/domain/types.ts';
  import { jurisdictionBalances } from '#lib/domain/jurisdictions.ts';
  import AssignCountryButton from './AssignCountryButton.svelte';
  import CountryFlag from './CountryFlag.svelte';
  import { estimateMoney } from './display';

  let { data, valuation }: { data: PortfolioData; valuation: PortfolioValuation } = $props();
  let rows = $derived(jurisdictionBalances(data, valuation));
</script>

<section class="allocation-panel" aria-labelledby="jurisdictions-heading">
  <div class="section-heading"><h2 id="jurisdictions-heading">By jurisdiction</h2></div>
  {#if rows.length}
    <table aria-label="Portfolio by jurisdiction">
      <thead><tr><th>Country</th><th>Value (USD)</th><th>Share</th></tr></thead>
      <tbody>
        {#each rows as row (row.key)}
          <tr>
            <td>
              <a href={`/assets?country=${row.key}`}>{#if row.key !== 'unspecified'}<CountryFlag code={row.key} /> {/if}{row.label}</a>
              {#if row.key === 'unspecified'}<div class="assign-action"><AssignCountryButton {data} /></div>{/if}
            </td>
            <td>{estimateMoney(row.value?.toFixed() ?? null, row)}{#if row.missing}<small>{row.missing} unvalued</small>{/if}</td>
            <td>{row.share === null ? '—' : row.share.abs().gt(0) && row.share.abs().lt('0.1') ? (row.share.isNegative() ? '−<0.1%' : '<0.1%') : `${row.share.toFixed(1)}%`}</td>
          </tr>
        {/each}
      </tbody>
    </table>
    {#if valuation.quality === 'partial'}<p class="muted">Shares are available once the portfolio is fully valued.</p>{/if}
  {:else}
    <p class="muted allocation-empty">No assets yet.</p>
  {/if}
</section>

<style>
  table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
  th, td { padding: 9px 4px; text-align: right; }
  th { font-size: 12px; color: var(--muted); font-weight: 500; }
  td { border-top: 1px solid var(--line); }
  th:first-child, td:first-child { text-align: left; padding-left: 0; }
  td:not(:first-child) { white-space: nowrap; }
  .assign-action { margin-top: 4px; font-size: 13px; }
  td a { display: inline-flex; align-items: center; gap: 7px; }
  td a:hover { text-decoration: underline; }
  td small { display: block; color: var(--muted); }
</style>
