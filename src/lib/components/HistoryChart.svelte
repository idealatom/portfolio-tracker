<script lang="ts">
  import { onMount, untrack, type Snippet } from 'svelte';
  import type { ECharts } from 'echarts';
  import { compareSnapshots, Decimal, groupValuation } from '#lib/domain/index.ts';
  import type { PortfolioSettings, Snapshot, ValuedItem } from '#lib/domain/types.ts';
  import { combineStockGroups, shortPrice, shortQuantity, compactMoney, dateTime, estimateMoney, formatDigits, overviewMoney, signedMoney, startOfYear } from './display';
  import { numberStyle } from '#lib/client/number-style.svelte.ts';
  import { theme } from '#lib/client/theme.svelte.ts';
  import type { HoldingHistoryPoint } from '#lib/domain/holding-history.ts';
  import RollingNumber from './RollingNumber.svelte';
  let { snapshots, settings, positionId, holdingPoints = [], priceSamples = [], period = $bindable('30D'), accountId, category = 'all', historyStartedAt, onrange, title = 'Portfolio value', current, hero = false, scope, meta, footer }: {
    /**
     * History at hand before `onrange` answers: all of it in the demo, none in the app. A new list means the portfolio
     * changed, so the chart reloads its range.
     */
    snapshots: Snapshot[];
    settings: PortfolioSettings;
    positionId?: string;
    holdingPoints?: HoldingHistoryPoint[];
    priceSamples?: Pick<HoldingHistoryPoint, 'at' | 'quantity' | 'valueUsd' | 'unitPriceUsd'>[];
    period?: string;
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

  let container: HTMLDivElement;
  let chart = $state<ECharts | null>(null);
  let from = $state('');
  let to = $state('');
  let historyLoading = $state(false);
  let historyError = $state('');
  let loadedSnapshots = $state<Snapshot[] | null>(null);
  let invalidRange = $derived(period === 'CUSTOM' && !!from && !!to && from > to);
  type HistoryPoint = Pick<Snapshot, 'timestamp' | 'valueUsd' | 'compositionKey' | 'quality' | 'precision' | 'roundingErrorUsd' | 'carryOnly'> & { unavailable?: boolean; marketPriceUsd?: string };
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
    const saved = (loadedSnapshots ?? snapshots).filter((point) => Date.parse(point.timestamp) >= (range.start ?? 0) && Date.parse(point.timestamp) <= range.end && (!positionId || point.detailed)).map((point): HistoryPoint | null => {
      if (positionId) {
        const item = point.items.find((item) => item.positionId === positionId);
        return item ? { ...point, valueUsd: item.valueUsd ?? '0', compositionKey: item.quantity == null ? positionId : new Decimal(item.quantity).toFixed(), unavailable: item.valueUsd === null, precision: item.precision, roundingErrorUsd: item.roundingErrorUsd, quality: item.valueUsd === null ? 'partial' : item.stale ? 'mixed' : 'complete' } : null;
      }
      if (accountId || category !== 'all') {
        const groups = point.summaries?.[accountId ? 'accounts' : 'categories'] ?? groupValuation(point, accountId ? 'account' : 'category');
        const group = (accountId ? groups : combineStockGroups(groups)).find((group) => group.key === (accountId ?? category));
        return group ? { ...point, valueUsd: group.valueUsd, precision: group.precision, roundingErrorUsd: group.roundingErrorUsd, quality: group.missingCount ? 'partial' : point.quality } : null;
      }
      return point;
    }).filter((point): point is HistoryPoint => point !== null).sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    if (!positionId || !holdingPoints.length) return saved;
    const byTime = new Map(saved.map(point => [Date.parse(point.timestamp), point]));
    for (const entry of [...holdingPoints, ...priceSamples]) {
      const time = Date.parse(entry.at);
      if (time < (range.start ?? 0) || time > range.end || byTime.has(time)) continue;
      byTime.set(time, { timestamp: entry.at, valueUsd: entry.valueUsd ?? '0', unavailable: entry.valueUsd === null,
        quality: entry.valueUsd === null ? 'partial' : 'complete', carryOnly: false, compositionKey: new Decimal(entry.quantity).toFixed(),
        marketPriceUsd: 'source' in entry ? undefined : entry.unitPriceUsd ?? undefined });
    }
    return [...byTime.values()].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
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
  let change = $derived(points.length > 1 && !first.unavailable && !last.unavailable ? compareSnapshots(first, last) : null);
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

  onMount(() => {
    let disposed = false;
    let observer: ResizeObserver;
    Promise.all([
      import('echarts/core'),
      import('echarts/charts').then(({ LineChart }) => LineChart),
      import('echarts/components').then(({ GridComponent, TooltipComponent, AriaComponent }) => [GridComponent, TooltipComponent, AriaComponent]),
      import('echarts/renderers').then(({ CanvasRenderer }) => CanvasRenderer)
    ]).then(([echarts, line, components, renderer]) => {
      if (disposed) return;
      echarts.use([line, ...components, renderer]);
      chart = echarts.init(container, undefined, { renderer: 'canvas' });
      observer = new ResizeObserver(() => chart?.resize()); observer.observe(container);
    }).catch(() => { if (!disposed) historyError = 'Could not load the chart. Reload the page to try again.'; });
    return () => { disposed = true; observer?.disconnect(); chart?.dispose(); };
  });

  function qualityNote(point: HistoryPoint) {
    if (point.unavailable) return 'Not valued at this time';
    if (point.quality === 'partial') return 'Valued portion only';
    if (point.quality === 'mixed') return 'Includes stale values';
    if (point.marketPriceUsd) return `Market price ${shortPrice(point.marketPriceUsd)} × ${shortQuantity(point.compositionKey)} held`;
    if (point.carryOnly) return 'Carried forward';
    return '';
  }

  $effect(() => {
    if (!chart) return;
    // The chart draws on a canvas, so it reads the theme tokens itself and redraws when the theme or the number style changes.
    void theme.dark;
    void [numberStyle.numberFormat, numberStyle.currencyFormat];
    const style = getComputedStyle(container);
    const token = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
    const muted = token('--muted', '#63737d'), ink = token('--ink', '#213340'), red = token('--red', '#b35151'), accent = token('--accent', '#147a6e');
    const surface = token('--surface', '#fff'), partial = token('--partial', '#b08a4a'), warning = token('--warning', '#986828');
    const color = trend < 0 ? red : accent;
    // Render the selected window even when its first days have no observations.
    const min = invalidRange ? undefined : range.start ?? undefined;
    const max = invalidRange || period === 'ALL' || (period === 'CUSTOM' && !to) ? undefined : range.end;
    const span = (max ?? (last ? Date.parse(last.timestamp) : range.end)) - (min ?? (first ? Date.parse(first.timestamp) : range.end));
    const axisDate = new Intl.DateTimeFormat('en-US', span <= 2 * 86400000 ? { hour: '2-digit', minute: '2-digit', hourCycle: settings.timeFormat === '12h' ? 'h12' : 'h23', timeZone: settings.timezone } : span > 400 * 86400000 ? { month: 'short', year: 'numeric', timeZone: settings.timezone } : { month: 'short', day: 'numeric', timeZone: settings.timezone });
    const gap = 36 * 3_600_000;
    const series = (include: (point: HistoryPoint) => boolean) => {
      const hasValue = (point: HistoryPoint) => include(point) && !point.unavailable;
      return points.flatMap((point, index) => {
        const time = Date.parse(point.timestamp);
        const previous = points[index - 1];
        const connected = [previous, points[index + 1]].some(neighbor =>
          neighbor && hasValue(neighbor) && Math.abs(Date.parse(neighbor.timestamp) - time) <= gap);
        const value: [string, number | null] = [point.timestamp, hasValue(point) ? Number(point.valueUsd) : null];
        // Keep isolated observations visible without drawing a line across gaps.
        const entry = { value, symbol: connected ? 'none' : 'circle' };
        return previous && time - Date.parse(previous.timestamp) > gap
          ? [{ value: [new Date(time - 1).toISOString(), null] as [string, null], symbol: 'none' }, entry]
          : [entry];
      });
    };
    const area = (alpha: number) => color.startsWith('#') && color.length === 7 ? `${color}${Math.round(alpha * 255).toString(16).padStart(2, '0')}` : color;
    chart.setOption({
      animation: false,
      aria: { enabled: true, description: `${title} over time. Gaps and partial valuations are not connected.` },
      grid: { left: 4, right: 12, top: 12, bottom: 4, containLabel: true },
      tooltip: {
        trigger: 'axis', confine: true, renderMode: 'html', backgroundColor: token('--surface-raised', '#fff'), borderColor: token('--line', '#e3e9ec'), borderWidth: 1, padding: [10, 12],
        extraCssText: `box-shadow:${token('--shadow-pop', '0 8px 24px #142c3526')};border-radius:10px;`,
        axisPointer: { type: 'line', lineStyle: { color: token('--chart-pointer', '#9fb0b5'), type: 'dashed', width: 1 } },
        formatter: (params: unknown) => {
          const entries = (Array.isArray(params) ? params : [params]) as { value?: [string, number | null] }[];
          const timestamp = entries.find(entry => entry.value?.[1] != null)?.value?.[0] ?? entries[0]?.value?.[0];
          const point = points.find((item) => item.timestamp === timestamp);
          if (!point) return '';
          const delta = first && !point.unavailable && !first.unavailable && point !== first ? new Decimal(point.valueUsd).minus(first.valueUsd) : null;
          const note = [qualityNote(point), compositionChanges.has(point.timestamp) ? 'Holdings changed' : ''].filter(Boolean).join(' · ');
          return `<div style="font:500 12px/1.5 system-ui,sans-serif;color:${muted}">${dateTime(point.timestamp, settings)}</div>`
            + `<div style="font:600 16px/1.4 system-ui,sans-serif;color:${ink};font-variant-numeric:tabular-nums">${displayValue(point.unavailable ? null : point.valueUsd, point)}</div>`
            + (delta ? `<div style="font:500 12px/1.5 system-ui,sans-serif;color:${delta.lt(0) ? red : accent}">${displayChange(delta.toFixed())} since ${dateTime(first.timestamp, settings).replace(/, \d{4}/, '')}</div>` : '')
            + (note ? `<div style="font:400 11px/1.5 system-ui,sans-serif;color:${warning};margin-top:2px">${note}</div>` : '');
        }
      },
      xAxis: { type: 'time', min, max, boundaryGap: false, axisLine: { show: false }, axisTick: { show: false }, splitLine: { show: false }, axisLabel: { color: muted, fontSize: 11, hideOverlap: true, margin: 12, formatter: (value: number) => axisDate.format(value) } },
      yAxis: { type: 'value', scale: true, splitNumber: 4, axisLabel: { color: muted, fontSize: 11, formatter: (value: number) => compactMoney(String(value)) }, splitLine: { lineStyle: { color: token('--line-soft', '#edf1f3'), type: 'dashed' } } },
      series: [
        { name: 'Value', type: 'line', connectNulls: false, showSymbol: true, symbolSize: 8, smooth: 0.15, sampling: 'lttb', lineStyle: { color, width: 2 }, itemStyle: { color, borderColor: surface, borderWidth: 2 },
          emphasis: { focus: 'none', scale: 1.4 },
          areaStyle: { color: { type: 'linear', x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: area(0.2) }, { offset: 1, color: area(0) }] } },
          data: series(point => point.quality !== 'partial') },
        ...(hasPartial ? [{ name: 'Valued portion', type: 'line', connectNulls: false, showSymbol: true, symbolSize: 7, smooth: 0.15, lineStyle: { color: partial, width: 2, type: 'dotted' }, itemStyle: { color: partial, borderColor: surface, borderWidth: 2 }, data: series(point => point.quality === 'partial') }] : [])
      ]
    }, true);
  });
</script>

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
  {#if historyError || invalidRange}<p class="form-error" role="alert">{invalidRange ? 'End date must be on or after the start date.' : historyError}</p>{/if}
  <div class="chart-wrap" aria-busy={historyLoading}><div bind:this={container} class="chart-canvas" role="img" aria-label={`${title} history`}></div>{#if !points.length}<div class="chart-empty" role="status"><strong>{invalidRange ? 'Check the date range' : historyLoading ? 'Loading history…' : historyError ? 'History is unavailable' : snapshots.length || historyStartedAt ? 'No observations in this range' : 'No history yet'}</strong></div>{/if}</div>
  {#if points.some(point => point.marketPriceUsd)}<p class="price-note">Between on-chain balance changes, values use the quantity held and the market price at that time.</p>{/if}
  {#if points.length && hasPartial}<div class="chart-notes"><span><i class="legend-line partial" aria-hidden="true"></i>Dotted: valued portion only</span></div>{/if}
  {@render footer?.()}
</section>

<style>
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
  .price-note { margin-top: 8px; font-size: 12px; color: var(--muted); }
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
