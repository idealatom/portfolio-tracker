<script lang="ts">
  import { onMount } from 'svelte';
  import { portfolio } from '#lib/client/portfolio.svelte.ts';
  import { chainById } from '#lib/catalog.ts';
  import type { BalanceSeries, ScanReport } from '#lib/domain/backfill.ts';

  let { accountId, series = $bindable(), enabled = $bindable(), onshow }: {
    accountId?:string; series:BalanceSeries[]; enabled:boolean; onshow:()=>void
  } = $props();
  const accounts = $derived(portfolio.data?.accounts.filter(a=>!a.archived && ['bitcoin','debank'].includes(a.source)) ?? []);
  let reports = $state.raw<ScanReport[]>([]);
  let busy = $state(false), open = $state(false), from = $state(''), error = $state('');
  let revision = $state(0);
  const label = $derived(accountId ? 'Backfill history' : 'Backfill all wallets');
  const relevant = $derived(reports.filter(r=>!accountId || accountId===r.accountId));
  const active = $derived(series.filter(s=>!accountId || s.accountId===accountId));
  const runs = $derived([...new Set(relevant.filter(r=>r.status!=='cancelled').map(r=>r.run))]);
  const pending = (r:ScanReport)=>r.status==='pending' || r.status==='running';
  const count = (n:number, noun:string)=>n+' '+noun+(n===1?'':'s');
  const date = (sec:number) => new Date(sec*1000).toISOString().slice(0,10);

  async function execute(action:string, run?:string, refresh=false) {
    const current=++revision;
    busy=true;
    error='';
    try {
      const reply=await portfolio.backfill(action, action==='start'?{accountId,from}:{run});
      if (current!==revision) return;
      reports=reply.reports;
      if (action==='start' && accountId) reports=(await portfolio.backfill('status')).reports;
      if (refresh && (series.length || reports.some(r=>r.active))) {
        const result=await portfolio.backfill('read');
        if (current!==revision) return;
        series=result.series;
        if (action==='apply' || action==='undo') window.dispatchEvent(new Event('wallet-history-updated'));
        if (action==='apply' && active.length) { enabled=true; onshow(); }
      }
    } catch (cause) { error=cause instanceof Error ? cause.message : 'Could not load history.'; }
    finally { if (current===revision) busy=false; }
  }
  onMount(()=>{
    const reload = ()=>void execute('status',undefined,true);
    window.addEventListener('wallet-history-updated',reload);
    void execute('status',undefined,true);
    const id=setInterval(()=>{ if (!busy && reports.some(pending)) void execute('status'); },4000);
    return ()=>{ clearInterval(id); window.removeEventListener('wallet-history-updated',reload); revision++; };
  });
</script>

<div class="wallet-tools">
  {#if active.length}
    <div class="periods" role="group" aria-label="History source">
      <button type="button" class:active={enabled} aria-pressed={enabled} onclick={()=>enabled=true}>Reconstructed</button>
      <button type="button" class:active={!enabled} aria-pressed={!enabled} onclick={()=>enabled=false}>Recorded</button>
    </div>
    {#if enabled}<button class="text-link" type="button" onclick={onshow}>Since {date(Math.min(...active.map(s=>s.events[0][0])))} ↗</button>{/if}
  {/if}
  <button type="button" class="text-link toggle" aria-expanded={open} onclick={()=>{open=!open;if(open)void execute('status',undefined,true);}}>
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 4v6h6M3.5 9a9 9 0 1 1 .2 7M12 7v5l3 2"/></svg>
    {label}
  </button>
  {#if relevant.some(pending)}<span role="status">{relevant.filter(r=>!pending(r)).length} / {relevant.length} networks checked</span>
  {:else if relevant.some(r=>r.status==='ready')}<span role="status">Preview ready</span>{/if}
</div>
{#if error}<p class="form-error" role="alert">{error}</p>{/if}
{#if open}
  <section class="scan" aria-label="Wallet history">
    <div class="controls">
      <strong>{accountId ? accounts.find(a=>a.id===accountId)?.name : count(accounts.length,'wallet')}</strong>
      <label>From · UTC <input type="date" max={date(Date.now()/1000)} bind:value={from}/></label>
      {#if !from}<span>All available dates</span>{/if}
      <button type="button" class="button primary" disabled={busy || relevant.some(r=>pending(r)||r.status==='ready')} onclick={()=>execute('start')}>Preview history</button>
    </div>
    <p>Before the first sync only. Public explorers and archive nodes receive wallet addresses. Bitcoin keys stay here. Prices come from DefiLlama. DeFi, loans and liquidity pools are excluded. Missing prices leave gaps.</p>
    {#each runs as run}
      {@const rows=reports.filter(r=>r.run===run)}
      {@const selected=rows.filter(r=>!accountId || accountId===r.accountId)}
      <div class="controls">
        <strong>{rows.some(pending)?'Scanning':rows.some(r=>r.status==='ready')?'Preview':'Applied'} · {selected.reduce((sum,r)=>sum+r.events,0)} observations</strong>
        {#if rows.some(pending)}<progress max={rows.length} value={rows.filter(r=>!pending(r)).length}></progress>{/if}
        {#if accountId && selected.length!==rows.length}<span>Manage this batch in Overview</span>
        {:else if rows.some(r=>r.status==='applied')}
          <button class="button secondary" type="button" disabled={busy} onclick={()=>execute('undo',run,true)}>Undo backfill</button>
        {:else}
          {#if !rows.some(pending)}<button type="button" class="button primary" disabled={busy || !rows.some(r=>r.events)} onclick={()=>execute('apply',run,true)}>Apply history</button>{/if}
          <button type="button" class="button secondary" disabled={busy} onclick={()=>execute('cancel',run)}>Cancel</button>
        {/if}
      </div>
      <div class="results">
        {#each selected as row}
          <div class="result">
            <b>{accounts.find(a=>a.id===row.accountId)?.name} · {chainById(row.chain)?.name ?? 'Bitcoin'}</b>
            <span>{row.first ? date(row.first) : pending(row) ? row.status : 'No data'} · {count(row.assets,'asset')} · {count(row.events,'observation')}</span>
            {#if row.details?.length}<span>{row.details.join(' · ')}</span>{/if}
            {#if row.active && row.status!=='applied'}<span>Previous history still active</span>{/if}
            {#if row.gaps.length}<span class="warning">{row.gaps.join(' · ')}</span>{/if}
          </div>
        {/each}
      </div>
    {/each}
  </section>
{/if}

<style>
  .wallet-tools,.controls { display:flex; align-items:center; gap:8px 14px; flex-wrap:wrap; color:var(--muted); font-size:12px; }
  .wallet-tools { margin:0 0 14px; }
  .toggle { display:inline-flex; align-items:center; gap:5px; margin-left:auto; }
  .scan { padding:16px; background:var(--fill); border-radius:12px; margin-bottom:16px; font-size:12px; }
  .scan p { line-height:1.5; color:var(--muted); margin:10px 0; }
  .scan strong { color:var(--ink); }
  .controls label { display:flex; flex-wrap:wrap; align-items:center; gap:8px; }
  .controls input { width:auto; min-height:32px; }
  .controls button { min-height:32px; font-size:12px; }
  .results { overflow:auto; max-height:220px; margin-top:10px; }
  .result { display:flex; flex-wrap:wrap; gap:5px 12px; align-items:baseline; border-top:1px solid var(--line); padding:9px 0; }
  .result b { font-weight:600; overflow-wrap:anywhere; }
  .warning { color:var(--warning-ink); }
  @media(max-width:600px) { .toggle { margin-left:0; } .scan{padding:12px;} }
</style>
