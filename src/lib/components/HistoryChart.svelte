<script lang="ts">
  import LayerMovements from './LayerMovements.svelte';
  import { chartLayerOrder, chartLayerStack, chartLayerValues, layerHoldings, layerNames, layerValues, layers, layerSelection, layerExtent, snapshotLayers, type Attribution, type Layer } from '#lib/domain/layers.ts';
  import { portfolio } from '#lib/client/portfolio.svelte.ts';
  import { onMount, untrack, type Snippet } from 'svelte';
  import { devicePixelRatio } from 'svelte/reactivity/window';
  import { drawHistory, layerColors, nearestPoint } from './history-plot.ts';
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
    current?: { valueUsd: string | null; items?: ValuedItem[]; quality?: Snapshot['quality'] } & Pick<ValuedItem, 'precision' | 'roundingErrorUsd'>;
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
  let tipAbove = $state(false);
  let period = $state('30D');
  let from = $state('');
  let to = $state('');
  const chartLayerNames = { ...layerNames, combinedCrypto: 'Crypto + stablecoins' };
  let selected = $state<Layer[]>([...layers]);
  const layersPreference = 'portfolio-overview-show-layers';
  let showLayers = $state(false);
  let canShowLayers = $derived(hero && category === 'all' && !accountId);
  let layered = $derived(canShowLayers && showLayers);

  function setShowLayers(enabled: boolean) {
    showLayers = enabled;
    localStorage.setItem(layersPreference, String(enabled));
  }
  let report = $state<Attribution | null>(null);
  let reportError = $state('');
  let reportBusy = $state(false);
  let historyLoading = $state(false);
  let historyError = $state('');
  let loadedSnapshots = $state<Snapshot[] | null>(null);
  let invalidRange = $derived(period === 'CUSTOM' && !!from && !!to && from > to);
  type HistoryPoint = Snapshot & { unavailable?: boolean };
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
    return (loadedSnapshots ?? snapshots).filter((point) => Date.parse(point.timestamp) >= (range.start ?? 0) && Date.parse(point.timestamp) <= range.end && (!positionId || point.detailed)).map((point): HistoryPoint | null => {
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
  let allLayers = $derived(layered ? points.map(point => ({
    timestamp: point.timestamp,
    ...chartLayerValues(point, layers, report?.valued?.[point.id] ?? report?.recovered[point.id])
  })) : []);
  const order = $derived(chartLayerOrder(allLayers));
  const orderedLayers = $derived(order.filter(layer => selected.includes(layer)));
  // The axis must also contain individual negative balances concealed by a legacy combined total.
  const extent = $derived(layerExtent(allLayers.map((sample, index) => {
    const id = points[index].id;
    const split = report?.valued?.[id] ?? report?.recovered[id];
    return sample.combined && split ? { ...sample, values: split } : sample;
  })));
  let breakdown = $derived(new Map(layered ? points.map(point => [point, chartLayerValues(
    point, selected, report?.valued?.[point.id] ?? report?.recovered[point.id]
  )]) : []));
  let stack = $derived(chartLayerStack([...breakdown].map(([point, entry]) => ({
    timestamp: point.timestamp, ...entry
  })), orderedLayers));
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
  // Refresh throttling can leave the latest saved observation behind the live headline.
  const historicalEnd = $derived(period === 'CUSTOM' && !!to);
  const live = $derived(layered && !historicalEnd && current?.items ? layerHoldings(current.items) : undefined);
  const coverage = $derived(live ? layerValues(live) : last && (report?.recovered[last.id] ?? snapshotLayers(last)));
  const balances = $derived(live ? layerValues(live, true) : last && (report?.valued?.[last.id] ?? coverage));
  const selection = $derived.by(() => {
    const entry = last && breakdown.get(last);
    if (!live && entry?.combined) {
      return layerSelection(entry.values, selected, last.quality === 'partial' ? coverage : entry.values);
    }
    return layerSelection(balances, selected, coverage);
  });

  function toggleLayer(key: Layer) {
    selected = selected.includes(key) ? selected.filter(value => value !== key) : [...selected, key];
  }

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

  $effect(() => {
    report = null;
    reportError = '';
    reportBusy = false;
    if (!layered || invalidRange) return;
    const start = range.start === null ? historyStartedAt ?? '1970-01-01T00:00:00Z' : new Date(range.start).toISOString();
    const end = new Date(range.end).toISOString();
    if (start > end) return;
    let cancelled = false;
    reportBusy = true;
    untrack(() => portfolio.loadAttribution(start, end)).then(result => { if (!cancelled) report = result; })
      .catch(() => { if (!cancelled) reportError = 'Could not load change drivers.'; })
      .finally(() => { if (!cancelled) reportBusy = false; });
    return () => { cancelled = true; };
  });

  onMount(() => {
    if (hero) showLayers = localStorage.getItem(layersPreference) === 'true';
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
    scale = drawHistory(canvas, samples, {
      width, height, start, end, date, falling: trend < 0, ratio: devicePixelRatio.current ?? 1,
      allocation: layered ? { stack, extent } : undefined
    });
  });

  const categoryMarks = $derived.by(() => {
    if (!layered || !report || !scale) return [];
    const marks = [];
    for (const [timestamp, events] of Object.entries(report.reclassifications ?? {})) {
      const relevant = events.filter(event => selected.includes(event.from) || selected.includes(event.to));
      const index = nearestPoint(samples, Date.parse(timestamp));
      if (!relevant.length || points[index]?.timestamp !== timestamp) continue;
      const text = relevant.map(({ from, to, count }) =>
        `${count} ${count === 1 ? 'position' : 'positions'} reclassified: ${layerNames[from]} → ${layerNames[to]}`).join(' · ');
      marks.push({ index, text, x: scale.x(samples[index].time), y: scale.y(Number(points[index].valueUsd)) });
    }
    return marks;
  });

  function inspect(event: PointerEvent) {
    const bounds = canvas.getBoundingClientRect();
    tipAbove = layered && width < 500 && bounds.top > 246;
    const x = event.clientX - bounds.left;
    const mark = categoryMarks.find(mark => Math.hypot(mark.x - x, mark.y - (event.clientY - bounds.top)) < 10);
    pointer = mark?.x ?? x;
  }

  const tooltip = $derived.by(() => {
    if (pointer === null || !scale || !samples.length || pointer < scale.left - 6 || pointer > scale.right + 6) return null;
    const index = nearestPoint(samples, scale.time(pointer));
    const point = points[index];
    const delta = !point.unavailable && !first.unavailable && point !== first ? new Decimal(point.valueUsd).minus(first.valueUsd) : null;
    const note = [categoryMarks.find(mark => mark.index === index)?.text, qualityNote(point), compositionChanges.has(point.timestamp) ? 'Holdings changed' : ''].filter(Boolean).join(' · ');
    const entry = breakdown.get(point);
    const split = report?.valued?.[point.id] ?? report?.recovered[point.id];
    const values = split ?? entry?.values;
    const combined = entry?.combined && !split;
    const keys = orderedLayers.filter(key => !combined || key !== 'stable').reverse();
    const rows = keys.map(key => ({
      key: key === 'crypto' && combined ? 'combinedCrypto' as const : key,
      amount: values?.[key] ?? null
    }));
    const total = layerSelection(values, selected, combined ? values : report?.recovered[point.id] ?? point.layers ?? values);
    return { x: scale.x(samples[index].time), point, delta, note, rows, total, splitUnavailable: entry?.splitUnavailable };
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
  {#if historyError || invalidRange}<p class="form-error" role="alert">{invalidRange ? 'End date must be on or after the start date.' : historyError}</p>{/if}
  {#if canShowLayers}
    <div class="layer-toolbar">
      <label class="layer-toggle">
        <input type="checkbox" role="switch" checked={showLayers} onchange={event => setShowLayers(event.currentTarget.checked)} />
        Show layers
      </label>
      {#if layered}
        <div class="layer-totals">
          {historicalEnd ? 'Selected at period end' : 'Selected'}
          <strong>{selection.amount == null ? '—' : displayValue(selection.amount, historicalEnd ? last : current ?? last)}</strong>
          {#if selection.amount != null && selection.incomplete}<small>partial</small>{/if}
        </div>
      {/if}
    </div>
  {/if}
  <div class:layered class="plot-layout">
    <div class="plot">
      {#if layered}
        <div class="legend">
          <span><i class="line"></i>Whole portfolio</span>
          {#if stack.order.includes('combinedCrypto')}<span><i class="swatch combined"></i>{chartLayerNames.combinedCrypto}</span>{/if}
        </div>
      {/if}
      <div class="chart-wrap" aria-busy={historyLoading} role="img" aria-label={`${title} history. Gaps and partial valuations are not connected.`}>
        <canvas bind:this={canvas} bind:clientWidth={width} bind:clientHeight={height} class="chart-canvas" aria-hidden="true"
          onpointermove={inspect} onpointerdown={inspect} onpointercancel={() => pointer = null}
          onpointerleave={(event) => { if (event.pointerType !== 'touch') pointer = null; }}></canvas>
        {#each categoryMarks as mark}
          <i class="category-mark" style:left={mark.x+'px'} style:top={mark.y+'px'}></i>
        {/each}
        {#if tooltip && scale}
          {@const { point, delta, note, x } = tooltip}
          <div class="chart-crosshair" style:left={`${x}px`} style:top={`${scale.top}px`} style:height={`${scale.bottom - scale.top}px`}></div>
          <div class="chart-tip" class:above={tipAbove} bind:clientWidth={tipWidth} style:left={`${Math.max(0, Math.min(width - tipWidth - 2, x > width / 2 ? x - tipWidth - 16 : x + 14))}px`}>
            <span>{dateTime(point.timestamp, settings)}</span>
            {#if layered}
              {#each tooltip.rows as row}
                <div class="tip-row">
                  <i class="swatch" style:--swatch={'var(' + layerColors[row.key] + ')'}></i>
                  {chartLayerNames[row.key]} <b>{row.amount === null ? '—' : displayValue(row.amount, point)}</b>
                </div>
              {/each}
              <div class="tip-row tip-total">{tooltip.total.incomplete ? 'Selected (known)' : 'Selected'}
                <b>{tooltip.total.amount === null ? '—' : displayValue(tooltip.total.amount, point)}</b>
              </div>
              <div class="tip-row">Whole portfolio <b>{displayValue(point.valueUsd, point)}</b></div>
              {#if tooltip.splitUnavailable}<span class="note">Only the combined crypto and stablecoin value was saved.</span>{/if}
            {:else}
              <strong>{displayValue(point.unavailable ? null : point.valueUsd, point)}</strong>
              {#if delta}<span class="delta" class:loss={delta.lt(0)}>{displayChange(delta.toFixed())} since {dateTime(first.timestamp, settings).replace(/, \d{4}/, '')}</span>{/if}
            {/if}
            {#if note}<span class="note">{note}</span>{/if}
          </div>
        {/if}
        {#if !points.length}<div class="chart-empty" role="status"><strong>{invalidRange ? 'Check the date range' : historyLoading ? 'Loading history…' : historyError ? 'History is unavailable' : snapshots.length || historyStartedAt ? 'No observations in this range' : 'No history yet'}</strong></div>{/if}</div>
    </div>
    {#if layered}
      <div class="layer-picker">
        <div class="picker-heading">
          <span>{historicalEnd ? 'Period end' : 'Holdings'}</span>
          <button type="button" onclick={() => selected = selected.length === layers.length ? [] : [...layers]}>
            {selected.length === layers.length ? 'Clear all' : 'Show all'}
          </button>
        </div>
        <div class="layer-controls" role="group" aria-label="Portfolio layers">
          {#each [...order].reverse() as key (key)}
            {@const amount = balances?.[key]}
            <button type="button" aria-label={layerNames[key]} aria-pressed={selected.includes(key)}
              style:--swatch={'var(' + layerColors[key] + ')'} onclick={() => toggleLayer(key)}>
              <i class="swatch"></i>
              <span>{layerNames[key]}</span>
              <b>{amount == null ? '—' : displayValue(amount, historicalEnd ? last : current ?? last)}</b>
            </button>
          {/each}
        </div>
      </div>
    {/if}
  </div>
  {@render footer?.()}
  {#if layered}<LayerMovements {selected} {report} error={reportError} busy={reportBusy} />{/if}
</section>

<style>
  .layer-toolbar, .layer-toggle, .layer-totals, .legend, .legend span, .picker-heading, .tip-row {
    display:flex; align-items:center; gap:8px;
  }
  .layer-toolbar { justify-content:space-between; flex-wrap:wrap; margin:-4px 0 12px; }
  .layer-toggle { flex-direction:row; width:fit-content; min-height:32px; color:var(--label); font-size:13px; cursor:pointer; }
  .layer-toggle input { appearance:none; position:relative; width:32px; height:19px; min-height:0; border:0; border-radius:16px; padding:0; margin:0; background:var(--input-line); cursor:pointer; }
  .layer-toggle input::before { content:''; position:absolute; left:3px; top:3px; width:13px; height:13px; border-radius:50%; background:white; }
  .layer-toggle input:checked { background:var(--accent); }
  .layer-toggle input:checked::before { transform:translateX(13px); }
  .layer-totals, .legend, .picker-heading { font-size:12px; color:var(--muted); }
  .layer-totals { flex-wrap:wrap; gap:5px; }
  .layer-totals strong { color:var(--ink); font-size:16px; }
  .layer-totals small { color:var(--warning); }
  .plot-layout.layered { display:grid; grid-template-columns:minmax(0,1fr) minmax(245px,26%); gap:22px; border-top:1px solid var(--line); padding-top:14px; }
  .plot { min-width:0; }
  .legend { gap:6px 16px; flex-wrap:wrap; min-height:26px; }
  .line { width:18px; height:2px; background:var(--ink); }
  .swatch { flex:none; width:10px; height:10px; border-radius:3px; background:var(--swatch); }
  .combined { --swatch:var(--chart-neutral); }
  .layer-picker { border-left:1px solid var(--line); padding-left:18px; }
  .picker-heading { justify-content:space-between; padding:0 8px; }
  .picker-heading button { color:var(--accent); background:none; border:0; font-size:12px; font-weight:600; padding:6px 0; }
  .layer-controls { display:grid; }
  .layer-controls button { min-height:48px; display:flex; align-items:center; gap:9px; padding:8px; border:0; border-radius:7px; background:transparent; font-size:13px; color:var(--ink); text-align:left; }
  .layer-controls .swatch { width:15px; height:15px; display:grid; place-items:center; border-radius:4px; }
  .layer-controls button[aria-pressed=true] .swatch::after { content:''; width:7px; height:4px; transform:translateY(-1px) rotate(-45deg); border:solid var(--surface); border-width:0 0 2px 2px; }
  .layer-controls button:hover { background:var(--hover); }
  .layer-controls b, .tip-row b { margin-left:auto; font-weight:600; overflow-wrap:anywhere; }
  .layer-controls button[aria-pressed=false] { color:var(--muted); }
  .layer-controls button[aria-pressed=false] .swatch { background:transparent; border:1.5px solid var(--swatch); }
  .layer-controls button[aria-pressed=false] b { font-weight:400; }
  .tip-row { font-size:12px; line-height:1.65; }
  .tip-row b { padding-left:16px; color:var(--ink); }
  .tip-total { border-top:1px solid var(--line); margin-top:5px; padding-top:5px; }
  .category-mark { position:absolute; pointer-events:none; width:10px; height:10px; border:2px solid var(--ink); background:var(--surface); border-radius:50%; transform:translate(-50%,-50%); }
  .layered .chart-tip { z-index:2; width:min(248px,100%); }
  .layered .chart-tip > span:first-child { margin-bottom:5px; }
  .layered .chart-tip .note { font-size:11px; margin-top:4px; }
  @media (max-width:1000px) {
    .plot-layout.layered { grid-template-columns:1fr; gap:10px; }
    .layer-picker { border:0; padding:0; }
    .layer-controls { grid-template-columns:repeat(2,minmax(0,1fr)); column-gap:12px; }
    .layer-controls button { min-height:42px; }
  }
  @media (max-width:620px) {
    .layer-controls { gap:3px 8px; }
    .layer-controls button { display:grid; grid-template-columns:15px minmax(0,1fr); gap:2px 7px; padding:7px 4px; min-height:52px; }
    .layer-controls button span { font-size:12px; }
    .layer-controls button b { grid-column:2; margin-left:0; }
    .picker-heading { padding:0 4px; }
    .plot-layout.layered { padding-top:8px; gap:4px; }
    .hero .layer-toolbar { margin-bottom:6px; }
    .legend { gap:6px 12px; font-size:11px; }
    .layer-totals strong { font-size:14px; }
    .layered .chart-tip { top:0; }
  }
  .chart-canvas { display: block; touch-action:pan-y; }
  .chart-crosshair, .chart-tip { position: absolute; pointer-events: none; }
  .chart-crosshair { border-left: 1px dashed var(--chart-pointer); }
  .chart-tip { max-width: min(265px, 100%); width: max-content; top: 12px; padding: 10px 12px; background: var(--surface-raised); box-shadow: var(--shadow-pop); border: 1px solid var(--line); border-radius: 10px; font-size: 12px; line-height: 1.5; color: var(--muted); font-variant-numeric: tabular-nums; }
  .layered .chart-tip.above { top:auto; bottom:calc(100% + 3px); }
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
  .hero :global(.chart-wrap) { height: 280px; }
  @media (max-width: 780px) {
    .hero .chart-head { flex-direction: column; align-items: stretch; gap: 12px; }
    .hero .periods { justify-content: space-between; }
  }
  @media (max-width: 680px) {
    .chart-head { flex-direction: column; gap: 14px; }
    .chart-controls { width: 100%; }
    .hero .chart-value { font-size: 32px; }
    .hero .chart-value-row { gap:6px 12px; }
    .chart-value { font-size: 22px; }
    .hero :global(.chart-wrap) { height: 220px; }
  }
</style>
