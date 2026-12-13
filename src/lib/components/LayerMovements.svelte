<script lang="ts">
  import { Decimal } from '#lib/domain/decimal.ts';
  import { layerNames, type Attribution, type Layer, type Movement } from '#lib/domain/layers.ts';
  import { layerColors } from './history-plot.ts';
  import { signedMoney } from './display';

  let { report, selected, error, busy }: { report: Attribution | null; selected: Layer[]; error: string; busy: boolean } = $props();
  let expanded = $state<Layer[]>([]);
  const columns = [['change', 'Value change'], ['price', 'Price & FX'], ['quantity', 'Quantity change'], ['residual', 'Unexplained']] as const;
  const visible = $derived((report?.groups ?? []).filter(row => selected.includes(row.layer))
    .sort((a, b) => Number(b.available) - Number(a.available) || new Decimal(b.change).abs().cmp(new Decimal(a.change).abs())));
  const ranked = $derived(visible.filter(row => row.available).flatMap(group => group.instruments)
    .filter(row => !new Decimal(row.price).isZero()).sort((a, b) => new Decimal(b.price).abs().cmp(new Decimal(a.price).abs())).slice(0, 3));
</script>

{#snippet amounts(row: Movement, available: boolean, comparable = true)}
  {#each columns as [field, label]}
    <span class="amount" data-label={label} class:positive={available && Number(row[field]) > 0} class:negative={available && Number(row[field]) < 0}>{available && (comparable || field === 'change' || field === 'residual') ? signedMoney(row[field]) : '—'}</span>
  {/each}
{/snippet}

{#if error || busy || visible.length}
<section class="movement-panel" aria-label="Portfolio change drivers" aria-busy={busy}>
  <h3>What moved your portfolio</h3>
  {#if error}<p class="form-error" role="alert">{error}</p>
  {:else if busy}<p class="muted" role="status">Loading change drivers…</p>
  {:else if !visible.some(row => row.available)}<p class="muted">Insufficient data for this period</p>
  {:else}
    {#if ranked.length}<div class="drivers"><span>Largest price moves</span>{#each ranked as row}<strong>{row.name} <b class:negative={Number(row.price) < 0}>{signedMoney(row.price)}</b></strong>{/each}</div>{/if}
    <div class="movement-row labels"><span>Asset layer</span>{#each columns as [, label]}<span>{label}</span>{/each}</div>
    {#each visible as row (row.layer)}
      <div class="movement-row layer-row">
        <button type="button" disabled={!row.available || !row.instruments.length} aria-label={(expanded.includes(row.layer) ? 'Collapse ' : 'Expand ') + layerNames[row.layer]} aria-expanded={expanded.includes(row.layer)}
          onclick={() => expanded = expanded.includes(row.layer) ? expanded.filter(key => key !== row.layer) : [...expanded, row.layer]}>
          <i style:background={'var(' + layerColors[row.layer] + ')'}></i>
          {layerNames[row.layer]}
          {#if row.available && row.instruments.length}<span aria-hidden="true">{expanded.includes(row.layer) ? '▾' : '▸'}</span>{/if}
        </button>
        {#if row.available}{@render amounts(row, true, row.hasComparableInterval)}{:else}<span class="missing">Insufficient data</span>{/if}
      </div>
      {#if row.available && expanded.includes(row.layer)}
        {#each row.instruments as instrument (instrument.id)}
          <div class="movement-row detail"><span>{instrument.name}</span>{@render amounts(instrument, true)}</div>
        {/each}
      {/if}
    {/each}
  {/if}
</section>
{/if}

<style>
  .movement-panel { border-top:1px solid var(--line); padding-top:16px; margin-top:16px; }
  h3 { font-size:16px; margin:0 0 8px; }
  p { margin:6px 0; }
  .drivers { display:flex; flex-wrap:wrap; align-items:baseline; gap:4px 16px; font-size:12px; margin:4px 0 14px; color:var(--muted); }
  .drivers strong { color:var(--ink); font-weight:500; overflow-wrap:anywhere; }
  .drivers b,.positive { color:var(--accent); }
  .drivers b.negative,.negative { color:var(--red); }
  .movement-row { display:grid; grid-template-columns:minmax(150px,1.5fr) repeat(4,minmax(0,1fr)); align-items:baseline; gap:8px; padding:7px 0; font-size:13px; text-align:right; font-variant-numeric:tabular-nums; }
  .movement-row > :first-child { text-align:left; overflow-wrap:anywhere; }
  .labels { color:var(--muted); font-size:12px; }
  .layer-row { border-top:1px solid var(--line-soft); }
  .layer-row button { display:flex; align-items:center; gap:7px; min-height:28px; }
  .layer-row button:hover:enabled { color:var(--accent); }
  .layer-row i { width:10px; height:10px; border-radius:3px; flex:none; }
  .amount { overflow-wrap:anywhere; }
  .amount[data-label="Value change"] { font-weight:600; }
  .amount:not(.positive,.negative) { color:var(--muted); }
  .missing { color:var(--muted); grid-column:2/-1; font-size:12px; }
  button { background:none; border:0; color:var(--ink); font:inherit; font-weight:600; padding:1px 0; cursor:pointer; }
  button:disabled { cursor:default; }
  button span { display:inline-block; width:12px; color:var(--muted); }
  .detail { color:var(--muted); background:var(--fill); padding-inline:12px; }
  @media (max-width:680px) {
    .labels { display:none; }
    .drivers { display:grid; gap:6px; }
    .drivers strong { display:flex; gap:8px; justify-content:space-between; }
    .drivers b { flex:none; }
    .missing { grid-column:1/-1; }
    .movement-row:not(.labels) { grid-template-columns:repeat(2,minmax(0,1fr)); text-align:left; gap:6px 12px; padding:10px 4px; }
    .movement-row > :first-child { grid-column:1/-1; }
    .amount::before { content:attr(data-label); display:block; color:var(--muted); font-size:11px; }
    .detail { padding-inline:12px; }
  }
</style>
