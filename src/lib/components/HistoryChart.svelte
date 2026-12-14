<script lang="ts">
  import WalletBackfill from './WalletBackfill.svelte';
  import { reconstruct, type ChartSnapshot, type BalanceSeries } from '#lib/domain/backfill.ts';
  import { portfolio } from '#lib/client/portfolio.svelte.ts';

  import { untrack, type Snippet } from 'svelte';
  import { devicePixelRatio } from 'svelte/reactivity/window';
  import { drawHistory, nearestPoint } from './history-plot.ts';
  import { compareSnapshots, Decimal, groupValuation } from '#lib/domain/index.ts';
  import type { PortfolioSettings, Snapshot, ValuedItem } from '#lib/domain/types.ts';
  import { combineStockGroups, dateTime, estimateMoney, formatDigits, overviewMoney, signedMoney, startOfYear } from './display';
  import { numberStyle } from '#lib/client/number-style.svelte.ts';
  import { theme } from '#lib/client/theme.svelte.ts';
  import RollingNumber from './RollingNumber.svelte';
  let { snapshots, settings, positionId, accountId, category = 'all', historyStartedAt, onrange, title = 'Portfolio value', current, hero = false, scope, meta, footer }: {
    /**
     * History at hand before `onrange` answers: all of it in the demo, none in the app. A new list means the portfolio
     * changed, so the chart reloads its range.
     */
    snapshots: Snapshot[];
    settings: PortfolioSettings;
    positionId?: string;
    accountId?: string;
    /** History category key, or 'all' for the whole portfolio. */
    category?: string;
    historyStartedAt?: string | null;
    onrange?: (from: string, to: string, details: boolean) => Promise<Snapshot[]>;
    /** Small heading above the headline value. */
    title?: string;
    /** Headline value; defaults to the latest point in the selected range. */
    current?: { valueUsd: string | null } & Pick<ValuedItem, 'precision' | 'roundingErrorUsd'>;
    /** Larger headline and chart for the overview. */
    hero?: boolean;
    /** Replaces the small heading, e.g. with a picker for what the chart shows. */
    scope?: Snippet;
    meta?: Snippet;
    footer?: Snippet;
  } = $props();
  function displayValue(value: string | null, evidence?: Pick<ValuedItem, 'precision' | 'roundingErrorUsd'>) {
    return hero ? overviewMoney(value, evidence) : estimateMoney(value, evidence);
  }

  function displayChange(value: string, evidence?: Pick<ValuedItem, 'precision' | 'roundingErrorUsd'>) {
    return hero ? overviewMoney(value, evidence, true) : signedMoney(value, evidence);
  }

  let canvas: HTMLCanvasElement;
  let width = $state(0), height = $state(0), tipWidth = $state(0);
  let scale = $state.raw<ReturnType<typeof drawHistory>>();
  let pointer = $state<number | null>(null);
  let period = $state('30D');
  let from = $state('');
  let to = $state('');
  let historyLoading = $state(false);
  let historyError = $state('');
  let loadedSnapshots = $state<Snapshot[] | null>(null);
  let invalidRange = $derived(period === 'CUSTOM' && !!from && !!to && from > to);
  let walletSeries = $state.raw<BalanceSeries[]>([]);
  let reconstructed = $state(true);
  const wallets = $derived(new Map((portfolio.data?.accounts ?? []).filter(a=>a.source==='bitcoin'||a.source==='debank').map(a=>[a.id,a.name])));
  const eligible = $derived(!positionId && (category==='all'||category==='crypto') && (accountId?wallets.has(accountId):hero && wallets.size>0));
  function showAll() { period='ALL'; reconstructed=true; }
  function historical(rows:Snapshot[]):ChartSnapshot[] {
    if (!eligible || !reconstructed || invalidRange || !walletSeries.length) return rows;
    const start = historyStartedAt ? Date.parse(historyStartedAt)/1000 : (rows.length ? Date.parse(rows[0].timestamp)/1000 : Infinity);
    return reconstruct(rows,walletSeries,wallets,Math.ceil((range.start??0)/1000),Math.floor(range.end/1000),start,accountId);
  }
  type HistoryPoint = ChartSnapshot & { unavailable?: boolean };
  const periods = ['1D', '7D', '30D', '90D', 'YTD', '1Y', 'ALL', 'CUSTOM'];
  const periodDays: Record<string, number> = { '1D': 1, '7D': 7, '30D': 30, '90D': 90, '1Y': 365 };
  const periodLabels: Record<string, string> = { '1D': 'past 24 hours', '7D': 'past 7 days', '30D': 'past 30 days', '90D': 'past 90 days', YTD: 'year to date', '1Y': 'past year', ALL: 'all time', CUSTOM: 'selected range' };
  /** Start of a preset period in epoch milliseconds; null means from the first observation. */
  function periodStart(value: string, now = Date.now()) {
    if (value === 'YTD') return startOfYear(settings.timezone || 'UTC', now);
    return periodDays[value] ? now - periodDays[value] * 86400000 : null;
  }
  let range = $derived.by(() => {
    void snapshots;
    const now = Date.now();
    return {
      start: period === 'CUSTOM' ? (from ? Date.parse(from + 'T00:00:00Z') : null) : periodStart(period, now),
      end: period === 'CUSTOM' && to ? Date.parse(to + 'T23:59:59.999Z') : now
    };
  });
  let points = $derived.by(() => {
    if (invalidRange) return [];
    return historical(loadedSnapshots ?? snapshots).filter((point) => Date.parse(point.timestamp) >= (range.start ?? 0) && Date.parse(point.timestamp) <= range.end && (!positionId || point.detailed)).map((point): HistoryPoint | null => {
      if (positionId) {
        const item = point.items.find((item) => item.positionId === positionId);
        return item ? { ...point, valueUsd: item.valueUsd ?? '0', unavailable: item.valueUsd === null, precision: item.precision, roundingErrorUsd: item.roundingErrorUsd, quality: item.valueUsd === null ? 'partial' : item.stale ? 'mixed' : 'complete' } : null;
      }
      if (accountId || category !== 'all') {
        const groups = point.summaries?.[accountId ? 'accounts' : 'categories'] ?? groupValuation(point, accountId ? 'account' : 'category');
        const group = (accountId ? groups : combineStockGroups(groups)).find((group) => group.key === (accountId ?? category));
        return group ? { ...point, valueUsd: group.valueUsd, precision: group.precision, roundingErrorUsd: group.roundingErrorUsd, quality: group.missingCount ? 'partial' : point.quality } : null;
      }
      return point;
    }).filter((point): point is HistoryPoint => point !== null).sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  });
  let first = $derived(points[0]);
  let last = $derived(points[points.length - 1]);
  /** The usual time between observations in the window: a window that opens between two of them has not started late. */
  let spacing = $derived.by(() => {
    const gaps = points.slice(1).map((point, index) => Date.parse(point.timestamp) - Date.parse(points[index].timestamp)).sort((a, b) => a - b);
    return gaps.length ? gaps[gaps.length >> 1] : 0;
  });
  let startsLate = $derived(!historyLoading && !!first && range.start !== null
    && Date.parse(first.timestamp) - range.start > Math.max(spacing, Math.min(3_600_000, (range.end - range.start) * 0.05)));
  /** The first observation: its day for windows longer than two days, the day and time for shorter ones, as on the axis. */
  let firstSeen = $derived(!first ? '' : range.start !== null && range.end - range.start <= 2 * 86400000 ? dateTime(first.timestamp, settings)
    : new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: settings.timezone || 'UTC' }).format(new Date(first.timestamp)));
  let change = $derived(!first?.reconstruction && !last?.reconstruction && points.length > 1 && !first.unavailable && !last.unavailable ? compareSnapshots(first, last) : null);
  let compositionChanges = $derived(new Set(points.filter((point, index) => index > 0 && point.compositionKey !== points[index - 1].compositionKey).map(point => point.timestamp)));
  let trend = $derived(change ? Math.sign(Number(change.changeUsd)) : 0);
  let headline = $derived(current ?? (last ? { valueUsd: last.unavailable ? null : last.valueUsd, precision: last.precision, roundingErrorUsd: last.roundingErrorUsd } : null));
  let hasPartial = $derived(points.some(point => point.quality === 'partial' && !point.unavailable));
  let changePrecision = $derived(first?.precision === 'rounded' || last?.precision === 'rounded' ? { precision: 'rounded' as const } : undefined);

  $effect(() => {
    historyLoading = false;
    historyError = '';
    if (invalidRange) return;
    const start = range.start === null ? historyStartedAt ?? '1970-01-01T00:00:00Z' : new Date(range.start).toISOString();
    const end = new Date(range.end).toISOString();
    const details = !!positionId;
    if (!onrange || start > end) return;
    let cancelled = false;
    historyLoading = true;
    untrack(() => onrange!(start, end, details)).then((history) => { if (!cancelled) loadedSnapshots = history; }).catch((error) => { if (!cancelled) historyError = error instanceof Error ? error.message : 'Could not load history.'; }).finally(() => { if (!cancelled) historyLoading = false; });
    return () => { cancelled = true; };
  });

  function qualityNote(point: HistoryPoint) {
    if (point.unavailable) return 'Not valued at this time';
    if (point.quality === 'partial') return 'Valued portion only';
    if (point.quality === 'mixed') return 'Includes stale values';
    if (point.carryOnly) return 'Carried forward';
    return '';
  }

  const samples = $derived(points.map(point => ({
    time: Date.parse(point.timestamp), value: point.unavailable ? null : Number(point.valueUsd), partial: point.quality === 'partial'
  })));

  $effect(() => {
    pointer = null;
    if (!canvas || !width || !height) return;
    void [theme.dark, numberStyle.numberFormat, numberStyle.currencyFormat];
    const start = range.start ?? samples[0]?.time ?? range.end;
    const end = period === 'ALL' || (period === 'CUSTOM' && !to) ? samples.at(-1)?.time ?? range.end : range.end;
    const span = end - start;
    const date = new Intl.DateTimeFormat('en-US', span <= 2 * 86400000
      ? { hour: '2-digit', minute: '2-digit', hourCycle: settings.timeFormat === '12h' ? 'h12' : 'h23', timeZone: settings.timezone }
      : span > 400 * 86400000 ? { month: 'short', year: 'numeric', timeZone: settings.timezone }
      : { month: 'short', day: 'numeric', timeZone: settings.timezone });
    scale = drawHistory(canvas, samples, { width, height, start, end, date, falling: trend < 0, ratio: devicePixelRatio.current ?? 1 });
  });

  function inspect(event: PointerEvent) {
    pointer = event.clientX - canvas.getBoundingClientRect().left;
  }

  const tooltip = $derived.by(() => {
    if (pointer === null || !scale || !samples.length || pointer < scale.left - 6 || pointer > scale.right + 6) return null;
    const index = nearestPoint(samples, scale.time(pointer));
    const point = points[index];
    const delta = !point.reconstruction && !first.reconstruction && !point.unavailable && !first.unavailable && point !== first ? new Decimal(point.valueUsd).minus(first.valueUsd) : null;
    const note = [qualityNote(point), compositionChanges.has(point.timestamp) ? 'Holdings changed' : ''].filter(Boolean).join(' · ');
    return { x: scale.x(samples[index].time), point, delta, note };
  });
</script>

<svelte:window onpointerdown={(event) => { if (event.target !== canvas) pointer = null; }} />

<section class="chart-panel" class:hero>
  <div class="chart-head">
    <div class="chart-headline">
      {#if scope}
        <div class="chart-value-row">{#if headline}<div class="chart-value"><RollingNumber text={displayValue(headline.valueUsd, headline)} value={headline.valueUsd} /></div>{/if}{@render scope()}</div>
      {:else}
        <span class="eyebrow">{title}</span>
        {#if headline}<div class="chart-value"><RollingNumber text={displayValue(headline.valueUsd, headline)} value={headline.valueUsd} /></div>{/if}
      {/if}
      <div class="chart-change" class:up={trend > 0} class:down={trend < 0}>
        {#if change}
          <strong><span aria-hidden="true">{trend > 0 ? '▲' : trend < 0 ? '▼' : '•'}</span> {displayChange(change.changeUsd, changePrecision)}{#if !compositionChanges.size && change.changePercent !== null}<span class="change-percent">{Number(change.changePercent) > 0 ? '+' : ''}{formatDigits(Number(change.changePercent).toFixed(2))}%</span>{/if}</strong>
          <span class="muted">{startsLate ? `since ${firstSeen}` : periodLabels[period]}</span>
        {:else if startsLate}
          <span class="muted">First observation: {firstSeen}</span>
        {/if}
        {#if historyLoading}<span class="muted chart-loading">Loading…</span>{/if}
        {@render meta?.()}
      </div>
    </div>
    <div class="chart-controls">
      <div class="periods" role="group" aria-label="History period">{#each periods as value}<button type="button" class:active={period === value} aria-pressed={period === value} onclick={() => period = value}>{value === 'CUSTOM' ? 'Custom' : value}</button>{/each}</div>
      {#if period === 'CUSTOM'}<div class="chart-filters"><label>From<input type="date" bind:value={from}></label><label>To<input type="date" bind:value={to} min={from} aria-invalid={invalidRange}></label></div>{/if}
    </div>
  </div>
  {#if eligible}
    <WalletBackfill {accountId} bind:series={walletSeries} bind:enabled={reconstructed} onshow={showAll} />
  {/if}
  {#if historyError || invalidRange}<p class="form-error" role="alert">{invalidRange ? 'End date must be on or after the start date.' : historyError}</p>{/if}
  <div class="chart-wrap" aria-busy={historyLoading} role="img" aria-label={`${title} history. Gaps and partial valuations are not connected.`}>
    <canvas bind:this={canvas} bind:clientWidth={width} bind:clientHeight={height} class="chart-canvas" aria-hidden="true"
      onpointermove={inspect} onpointerdown={inspect} onpointercancel={() => pointer = null}
      onpointerleave={(event) => { if (event.pointerType !== 'touch') pointer = null; }}></canvas>
    {#if tooltip && scale}
      {@const { point, delta, note, x } = tooltip}
      <div class="chart-crosshair" style:left={`${x}px`} style:top={`${scale.top}px`} style:height={`${scale.bottom - scale.top}px`}></div>
      <div class="chart-tip" bind:clientWidth={tipWidth} style:left={`${Math.max(0, Math.min(width - tipWidth - 2, x > width / 2 ? x - tipWidth - 16 : x + 14))}px`}>
        <span>{dateTime(point.timestamp, settings)}</span>
        <strong>{displayValue(point.unavailable ? null : point.valueUsd, point)}</strong>
        {#if delta}<span class="delta" class:loss={delta.lt(0)}>{displayChange(delta.toFixed())} since {dateTime(first.timestamp, settings).replace(/, \d{4}/, '')}</span>{/if}
        {#if point.reconstruction}
          {@const info=point.reconstruction}
          <span class="note">Reconstructed · partial</span>
          {#if info.original!==null && !accountId && category==='all'}<span>Recorded {displayValue(info.original)}</span>{/if}
          {#each info.parts.slice(0,3) as part}
            <span>{Number(part.quantity).toLocaleString('en-US',{maximumSignificantDigits:6})} {part.symbol} × {part.price ? '$'+Number(part.price).toLocaleString('en-US',{maximumSignificantDigits:6}) : 'unpriced'} · {displayValue(part.value)} · {part.source} · DefiLlama</span>
          {/each}
          {#if info.parts.length>3}<span>+ {info.parts.length-3} more holdings</span>{/if}
        {:else if note}<span class="note">{note}</span>{/if}
      </div>
    {/if}
    {#if !points.length}<div class="chart-empty" role="status"><strong>{invalidRange ? 'Check the date range' : historyLoading ? 'Loading history…' : historyError ? 'History is unavailable' : snapshots.length || historyStartedAt ? 'No observations in this range' : 'No history yet'}</strong></div>{/if}</div>
  {#if points.length && hasPartial}<div class="chart-notes"><span><i class="legend-line partial" aria-hidden="true"></i>Dotted: valued portion only</span></div>{/if}
  {@render footer?.()}
</section>

<style>
  .chart-canvas { display: block; }
  .chart-crosshair, .chart-tip { position: absolute; pointer-events: none; }
  .chart-crosshair { border-left: 1px dashed var(--chart-pointer); }
  .chart-tip { max-width: min(265px, 100%); width: max-content; top: 12px; padding: 10px 12px; background: var(--surface-raised); box-shadow: var(--shadow-pop); border: 1px solid var(--line); border-radius: 10px; font-size: 12px; line-height: 1.5; color: var(--muted); font-variant-numeric: tabular-nums; }
  .chart-tip span, .chart-tip strong { display: block; }
  .chart-tip strong { color: var(--ink); font-size: 16px; font-weight: 600; }
  .chart-tip .delta { color: var(--accent); }
  .chart-tip .loss { color: var(--red); }
  .chart-tip .note { color: var(--warning); }
  .chart-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; margin-bottom: 18px; }
  .chart-headline { display: flex; flex-direction: column; gap: 4px; min-width: 0; flex: 1 1 auto; }
  .chart-value { font-size: 26px; font-weight: 600; letter-spacing: -.02em; line-height: 1.25; overflow-wrap: anywhere; }
  .hero .chart-value { font-size: 40px; letter-spacing: -.035em; line-height: 1.15; margin-top: 2px; }
  /* The value comes first; the picker for what it measures sits beside it and wraps below on narrow screens. */
  .chart-value-row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 16px; min-width: 0; }
  .chart-value-row .chart-value { margin-top: 0; }
  .chart-change { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; font-size: 13px; min-height: 22px; }
  .chart-change strong { font-weight: 600; color: var(--ink); display: inline-flex; align-items: center; gap: 6px; }
  .chart-change.up strong { color: var(--accent); }
  .chart-change.down strong { color: var(--red); }
  .chart-change strong span[aria-hidden] { font-size: 10px; }
  .change-percent { font-size: 12px; padding: 1px 7px; border-radius: 999px; background: var(--fill); }
  .up .change-percent { background: var(--accent-soft); }
  .down .change-percent { background: var(--red-soft); }
  .chart-change .muted { font-size: 13px; }
  .chart-loading { opacity: .8; }
  /* Custom dates open under the period buttons and span their width. */
  .chart-controls { display: flex; flex-direction: column; align-items: stretch; gap: 10px; flex-shrink: 0; }
  .chart-controls .chart-filters { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 0; }
  .chart-controls .chart-filters label { min-width: 0; }
  .chart-notes { display: flex; flex-wrap: wrap; gap: 6px 18px; margin-top: 12px; font-size: 12px; color: var(--muted); }
  .chart-notes > span { display: inline-flex; align-items: center; gap: 6px; }
  .legend-line { width: 16px; border-top: 2px dotted var(--partial); display: inline-block; }
  .hero :global(.chart-wrap) { height: 300px; }
  @media (max-width: 780px) {
    .hero .chart-head { flex-direction: column; align-items: stretch; gap: 12px; }
    .hero .periods { justify-content: space-between; }
  }
  @media (max-width: 680px) {
    .chart-head { flex-direction: column; gap: 14px; }
    .chart-controls { width: 100%; }
    .hero .chart-value { font-size: 32px; }
    .chart-value { font-size: 22px; }
    .hero :global(.chart-wrap) { height: 220px; }
  }
</style>
