<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import type { ECharts } from 'echarts';
  import { compareSnapshots, groupValuation } from '#lib/domain/index.ts';
  import type { PortfolioSettings, Snapshot } from '#lib/domain/types.ts';
  import { assetLabels, combineStockGroups, dateTime, estimateMoney } from './display';
  import SearchSelect from './SearchSelect.svelte';
  let { snapshots, settings, detailed = false, positionId, accountId, historyStartedAt, onrange }: { snapshots: Snapshot[]; settings: PortfolioSettings; detailed?: boolean; positionId?: string; accountId?: string; historyStartedAt?: string | null; onrange?: (from: string, to: string, details: boolean) => Promise<Snapshot[]> } = $props();
  let container: HTMLDivElement;
  let chart = $state<ECharts | null>(null);
  let period = $state('30D');
  let category = $state('all');
  let from = $state('');
  let to = $state('');
  let historyLoading = $state(false);
  let historyError = $state('');
  let loadedSnapshots = $state<Snapshot[] | null>(null);
  let invalidRange = $derived(period === 'CUSTOM' && !!from && !!to && from > to);
  let title = $derived(positionId ? 'Asset value' : accountId ? 'Account value' : 'Portfolio value');
  type HistoryPoint = Snapshot & { unavailable?: boolean };
  const periods = ['1D', '7D', '30D', '90D', '1Y', 'ALL', 'CUSTOM'];
  let points = $derived.by(() => {
    const days: Record<string, number> = { '1D': 1, '7D': 7, '30D': 30, '90D': 90, '1Y': 365 };
    const cutoff = period === 'CUSTOM' ? (from ? new Date(from + 'T00:00:00Z').getTime() : 0) : days[period] ? Date.now() - days[period] * 86400000 : 0;
    const end = period === 'CUSTOM' && to ? new Date(to + 'T23:59:59Z').getTime() : Infinity;
    return (loadedSnapshots ?? snapshots).filter((point) => Date.parse(point.timestamp) >= cutoff && Date.parse(point.timestamp) <= end && (!positionId || point.detailed)).map((point): HistoryPoint | null => {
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
    }).filter((point): point is HistoryPoint => point !== null).sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  });
  let change = $derived(points.length > 1 && !points[0].unavailable && !points[points.length - 1].unavailable ? compareSnapshots(points[0], points[points.length - 1]) : null);
  let compositionChanges = $derived(points.filter((point, index) => index > 0 && point.compositionKey !== points[index - 1].compositionKey));

  $effect(() => {
    snapshots;
    historyLoading = false;
    historyError = '';
    if (invalidRange) return;
    const ranges: Record<string, number> = { '1D': 1, '7D': 7, '30D': 30, '90D': 90, '1Y': 365 };
    const start = period === 'CUSTOM' ? from ? new Date(from + 'T00:00:00Z').toISOString() : historyStartedAt ?? '1970-01-01T00:00:00Z' : ranges[period] ? new Date(Date.now() - ranges[period] * 86400000).toISOString() : historyStartedAt ?? '1970-01-01T00:00:00Z';
    const end = period === 'CUSTOM' && to ? new Date(to + 'T23:59:59Z').toISOString() : new Date().toISOString();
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
      import('echarts/components').then(({ GridComponent, TooltipComponent, MarkLineComponent, AriaComponent }) => [GridComponent, TooltipComponent, MarkLineComponent, AriaComponent]),
      import('echarts/renderers').then(({ CanvasRenderer }) => CanvasRenderer)
    ]).then(([echarts, line, components, renderer]) => {
      if (disposed) return;
      echarts.use([line, ...components, renderer]);
      chart = echarts.init(container, undefined, { renderer: 'canvas' });
      observer = new ResizeObserver(() => chart?.resize()); observer.observe(container);
    }).catch(() => { if (!disposed) historyError = 'Could not load the chart. Reload the page to try again.'; });
    return () => { disposed = true; observer?.disconnect(); chart?.dispose(); };
  });

  $effect(() => {
    if (!chart) return;
    const span = points.length > 1 ? Date.parse(points[points.length - 1].timestamp) - Date.parse(points[0].timestamp) : Infinity;
    const intraday = period === '1D' || span < 86400000;
    const axisDate = new Intl.DateTimeFormat('en-US', {
      timeZone: settings.timezone,
      ...(intraday ? { hour: '2-digit', minute: '2-digit', ...(span < 300000 ? { second: '2-digit' } : {}), hourCycle: settings.timeFormat === '12h' ? 'h12' : 'h23' } : { month: 'short', day: 'numeric', ...(span > 365 * 86400000 ? { year: 'numeric' } : {}) })
    });
    const series = [
      { name: 'Net worth', test: (point: Snapshot) => point.quality === 'complete' && !point.carryOnly, color: '#147a6e', type: 'solid' },
      { name: 'Stale or carried value', test: (point: Snapshot) => point.quality === 'mixed' || point.carryOnly && point.quality !== 'partial', color: '#a37522', type: 'dashed' },
      { name: 'Valued portion', test: (point: Snapshot) => point.quality === 'partial', color: '#99623b', type: 'dotted' }
    ];
    const muted = getComputedStyle(container).getPropertyValue('--muted');
    chart.setOption({
      animation: false,
      aria: { enabled: true, description: `${title} over time. Gaps and partial valuations are not connected.` },
      grid: { left: 12, right: 20, top: 26, bottom: 24, containLabel: true },
      tooltip: { trigger: 'axis', confine: true, renderMode: 'richText', formatter: (params: unknown) => { const first = (Array.isArray(params) ? params[0] : params) as { value?: [string, number] }; const point = points.find((item) => item.timestamp === first?.value?.[0]); return point ? `${dateTime(point.timestamp, settings)}\n${estimateMoney(point.unavailable ? null : point.valueUsd, point)}` : ''; } },
      xAxis: { type: 'time', axisLine: { show: false }, axisTick: { show: false }, axisLabel: { color: muted, fontSize: 11, hideOverlap: true, formatter: (value: number) => axisDate.format(value) }, splitLine: { show: false } },
      yAxis: { type: 'value', scale: true, axisLabel: { color: muted, fontSize: 11, formatter: (value: number) => new Intl.NumberFormat('en-US', { notation: 'compact', style: 'currency', currency: 'USD', maximumFractionDigits: 1 }).format(value) }, splitLine: { lineStyle: { color: '#edf0f1' } } },
      series: series.map((line) => ({ name: line.name, type: 'line', connectNulls: false, showSymbol: true, symbolSize: 6, smooth: false, lineStyle: { color: line.color, width: 2, type: line.type }, itemStyle: { color: line.color }, markLine: line.name === 'Net worth' ? { symbol: 'none', silent: true, label: { show: false }, lineStyle: { color: '#a9b6b9', type: 'dotted', width: 1 }, data: compositionChanges.map((point) => ({ xAxis: point.timestamp, name: 'Portfolio composition changed' })) } : undefined, data: points.flatMap((point, index) => { const entries: [string, number | null][] = [[point.timestamp, line.test(point) && !point.unavailable ? Number(point.valueUsd) : null]]; if (index && Date.parse(point.timestamp) - Date.parse(points[index - 1].timestamp) > 36 * 3600000) entries.unshift([new Date(Date.parse(point.timestamp) - 1).toISOString(), null]); return entries; }) }))
    }, true);
  });
</script>

<section class="chart-panel">
  <div class="section-heading"><div><h2>{title}</h2><p class="muted">Saved observations · USD{historyLoading ? ' · Loading history…' : ''}</p></div><div class="periods" aria-label="History period">{#each periods as value}<button class:active={period === value} aria-pressed={period === value} onclick={() => period = value}>{value === 'CUSTOM' ? 'Custom' : value}</button>{/each}</div></div>
  {#if historyError || invalidRange}<p class="form-error" role="alert">{invalidRange ? 'End date must be on or after the start date.' : historyError}</p>{/if}
  {#if detailed || period === 'CUSTOM'}<div class="chart-filters">{#if detailed}<SearchSelect label="Historical category" bind:value={category} options={[{ value: 'all', label: 'All categories' }, ...Object.entries(assetLabels).map(([value, label]) => ({ value, label }))]} />{/if}{#if period === 'CUSTOM'}<label>From (UTC)<input type="date" bind:value={from}></label><label>To (UTC)<input type="date" bind:value={to} min={from} aria-invalid={invalidRange}></label>{/if}</div>{/if}
  <div class="chart-wrap" aria-busy={historyLoading}><div bind:this={container} class="chart-canvas" role="img" aria-label={`${title} history`}></div>{#if !points.length}<div class="chart-empty" role="status"><strong>{invalidRange ? 'Check the date range' : historyLoading ? 'Loading history…' : historyError ? 'History is unavailable' : snapshots.length || historyStartedAt ? 'No observations in this range' : 'Your history starts here'}</strong><span>{invalidRange ? 'Choose an end date on or after the start date.' : historyLoading ? 'Fetching saved observations for this period.' : historyError ? 'Choose another period to try again.' : snapshots.length || historyStartedAt ? 'Try a wider date range or another category.' : 'Save a balance or refresh a source to record your first observation.'}</span></div>{/if}</div>
  {#if points.length}<div class="chart-footer"><div><span class="muted">Value change</span><strong>{change ? estimateMoney(change.changeUsd, points[0]?.precision === 'rounded' || points[points.length - 1]?.precision === 'rounded' ? { precision: 'rounded' } : undefined) : 'More observations needed'}{#if !compositionChanges.length && change?.changePercent !== null && change?.changePercent !== undefined}<span class="change-percent">({Number(change.changePercent).toFixed(2)}%)</span>{/if}</strong></div><p>{dateTime(points[0].timestamp, settings)}{#if points.length > 1} — {dateTime(points[points.length - 1].timestamp, settings)}{/if}</p></div>{/if}
  {#if compositionChanges.length}<p class="notice">Portfolio composition changed. Percentage change is not comparable.</p>{/if}
  <div class="chart-legend"><span><i class="legend-dot"></i>Complete</span><span><i class="legend-dot stale"></i>Stale / carried forward</span><span><i class="legend-dot partial"></i>Valued portion</span></div>
  {#if detailed && points.length}<details class="history-values"><summary>View saved values</summary><div class="table-scroll"><table><thead><tr><th>Observed at</th><th>Value</th><th>Quality</th><th>Reason</th></tr></thead><tbody>{#each [...points].reverse() as point}<tr><td>{dateTime(point.timestamp, settings)}</td><td>{estimateMoney(point.unavailable ? null : point.valueUsd, point)}</td><td>{point.quality}{point.carryOnly ? ' · Carried forward' : ''}</td><td>{point.reason.replaceAll('_', ' ')}</td></tr>{/each}</tbody></table></div></details>{/if}
</section>
