import type { chartLayerStack, ChartLayer } from '#lib/domain/layers.ts';
import { compactMoney, formatDigits } from './display.ts';

type Point = { time: number; value: number | null; partial: boolean };
type Valued = Point & { value: number };
const GAP = 36 * 3_600_000;

/** Each run has one stroke style. A missing value or a long interval leaves visible whitespace. */
export function historySegments(points: Point[]) {
  const segments: Valued[][] = [];
  let current: Valued[] = [];
  for (const point of points) {
    if (point.value === null) { current = []; continue; }
    const last = current.at(-1);
    if (!last || last.partial !== point.partial || point.time - last.time > GAP) {
      current = [];
      segments.push(current);
    }
    current.push({ ...point, value: point.value });
  }
  return segments;
}

export function nearestPoint(points: Point[], time: number) {
  let low = 0, high = points.length - 1;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (points[mid].time < time) low = mid + 1;
    else high = mid;
  }
  return low > 0 && time - points[low - 1].time < points[low].time - time ? low - 1 : low;
}

export function priceTicks(low: number, high: number) {
  if (low === high) {
    const padding = Math.abs(low) * 0.05 || 1;
    low -= padding;
    high += padding;
  }
  const unit = (high - low) / 5;
  const power = 10 ** Math.floor(Math.log10(unit));
  const step = [1, 2, 2.5, 5, 10].find(n => n * power >= unit)! * power;
  const first = Math.floor(low / step);
  return Array.from({ length: Math.ceil(high / step) - first + 1 }, (_, i) => (first + i) * step);
}

export const layerColors: Record<ChartLayer, string> = {
  crypto: '--chart-4', stable: '--chart-1', equity: '--chart-2',
  cash: '--chart-3', other: '--chart-6', combinedCrypto: '--chart-neutral'
};

interface Allocation {
  stack: ReturnType<typeof chartLayerStack>;
  extent: { low: number; high: number };
}

interface Layout {
  allocation?: Allocation;
  width: number; height: number; ratio: number;
  start: number; end: number; falling: boolean;
  date: Intl.DateTimeFormat;
}

type BandPoint = { x: number; top: number; base: number };

/** Trace both edges of each continuous band. A missing observation ends the polygon. */
function drawAllocation(ctx: CanvasRenderingContext2D, { stack }: Allocation, x: (time: number) => number,
  y: (amount: number) => number, color: (name: string) => string) {
  const rows = stack.rows.map(row => ({ x: x(Date.parse(row.timestamp)), values: row.values, positive: 0, negative: 0 }));
  ctx.save();
  ctx.setLineDash([]);
  stack.order.forEach((layer, index) => {
    const band: BandPoint[] = [];
    ctx.fillStyle = color(layerColors[layer]);
    function flush() {
      if (band.length > 1) {
        ctx.beginPath();
        ctx.moveTo(band[0].x, band[0].top);
        for (const point of band) ctx.lineTo(point.x, point.top);
        for (let i = band.length - 1; i >= 0; i--) ctx.lineTo(band[i].x, band[i].base);
        ctx.closePath();
        ctx.globalAlpha = layer === 'combinedCrypto' ? 0.48 : 0.78;
        ctx.fill();
      }
      band.length = 0;
    }
    let previous: { x: number; value: number; positive: number; negative: number } | undefined;
    for (const row of rows) {
      const value = row.values[index];
      if (value === null) { flush(); previous = undefined; continue; }
      const side = value < 0 ? 'negative' : 'positive';
      const base = row[side];
      if (previous && Math.sign(previous.value) !== Math.sign(value)) {
        // A zero between assets and debt belongs on both baselines. Never draw across the gap.
        const fraction = previous.value / (previous.value - value);
        const at = previous.x + (row.x - previous.x) * fraction;
        const start = previous;
        const edge = (key: 'positive' | 'negative') => {
          const height = y(start[key] + (row[key] - start[key]) * fraction);
          return { x: at, base: height, top: height };
        };
        if (previous.value) band.push(edge(previous.value < 0 ? 'negative' : 'positive'));
        flush();
        if (value) band.push(edge(side));
      }
      previous = { x: row.x, value, positive: row.positive, negative: row.negative };
      if (!value) continue;
      row[side] += value;
      band.push({ x: row.x, base: y(base), top: y(row[side]) });
    }
    flush();
  });
  ctx.globalAlpha = 1;
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = color('--surface');
  stack.markers.forEach((markers, i) => {
    ctx.fillStyle = color(layerColors[stack.order[i]]);
    for (const [timestamp, amount] of markers) {
      ctx.beginPath();
      ctx.arc(x(Date.parse(timestamp)), y(amount), 3.5, 0, 2 * Math.PI);
      ctx.fill();
      ctx.stroke();
    }
  });
  ctx.restore();
}

/** Redraw only for a data, size or theme change. Hovering uses the returned scale and a DOM overlay. */
export function drawHistory(canvas: HTMLCanvasElement, points: Point[], layout: Layout) {
  const { width, height, ratio, start, end, date } = layout;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const ctx = canvas.getContext('2d')!;
  ctx.scale(ratio, ratio);
  const style = getComputedStyle(canvas);
  const color = (name: string) => style.getPropertyValue(name).trim();
  ctx.font = '11px system-ui, sans-serif';
  ctx.fillStyle = color('--muted');
  let low = layout.allocation?.extent.low ?? Infinity, high = layout.allocation?.extent.high ?? -Infinity;
  for (const point of points) if (point.value !== null) {
    low = Math.min(low, point.value);
    high = Math.max(high, point.value);
  }
  const ticks = priceTicks(low === Infinity ? 0 : low, high === -Infinity ? 0 : high);
  const labels = ticks.map(tick => compactMoney(String(tick)));
  if (new Set(labels).size < ticks.length) {
    const details = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumSignificantDigits: 12 });
    ticks.forEach((tick, i) => labels[i] = formatDigits(details.format(tick)));
  }
  const left = Math.ceil(Math.max(...labels.map(label => ctx.measureText(label).width))) + 12;
  const right = Math.max(width - 12, left + 1);
  const top = 12, bottom = height - 28;
  const x = (time: number) => left + (right - left) * (end === start ? 0.5 : (time - start) / (end - start));
  const y = (value: number) => bottom - (value - ticks[0]) * (bottom - top) / (ticks.at(-1)! - ticks[0]);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'right';
  ctx.strokeStyle = color('--line-soft');
  ctx.setLineDash([3, 3]);
  ticks.forEach((tick, i) => {
    const at = y(tick);
    ctx.fillText(labels[i], left - 8, at);
    ctx.beginPath(); ctx.moveTo(left, at); ctx.lineTo(right, at); ctx.stroke();
  });
  ctx.textAlign = 'left';
  const count = Math.max(1, Math.floor((right - left) / (ctx.measureText(date.format(start)).width + 34)));
  let lastEnd = -Infinity, lastLabel = '';
  for (let i = 0; i <= count; i++) {
    const time = start + (end - start) * i / count;
    const label = date.format(time);
    const size = ctx.measureText(label).width;
    const at = Math.max(0, Math.min(width - size, x(time) - size / 2));
    if (at < lastEnd + 8 || label === lastLabel) continue;
    ctx.fillText(label, at, height - 10);
    lastEnd = at + size;
    lastLabel = label;
  }
  if (layout.allocation) {
    drawAllocation(ctx, layout.allocation, x, y, color);
    if (low < 0) {
      ctx.setLineDash([]);
      ctx.strokeStyle = color('--muted');
      ctx.beginPath();
      ctx.moveTo(left, y(0));
      ctx.lineTo(right, y(0));
      ctx.stroke();
    }
  }
  const main = color(layout.allocation ? '--ink' : layout.falling ? '--red' : '--accent');
  const fill = ctx.createLinearGradient(0, top, 0, bottom);
  fill.addColorStop(0, main);
  fill.addColorStop(1, 'transparent');
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  for (const segment of historySegments(points)) {
    const first = segment[0], last = segment.at(-1)!;
    const stroke = first.partial && !layout.allocation ? color('--partial') : main;
    ctx.setLineDash(first.partial ? [2, 4] : []);
    ctx.strokeStyle = stroke;
    ctx.beginPath();
    // The first few equal balances can share a single pixel in a month or year view.
    if (x(last.time) - x(first.time) < 1 && segment.every(point => point.value === last.value)) {
      ctx.arc(x(last.time), y(last.value), 3.5, 0, Math.PI * 2);
      ctx.fillStyle = stroke;
      ctx.fill();
      continue;
    }
    ctx.moveTo(x(first.time), y(first.value));
    for (let i = 1; i < segment.length; i++) {
      const point = segment[i], previous = segment[i - 1];
      const px = x(point.time), before = x(previous.time);
      const offset = (px - before) * 0.15;
      if (layout.allocation || offset < 0.5) ctx.lineTo(px, y(point.value));
      else ctx.bezierCurveTo(before + offset, y(previous.value), px - offset, y(point.value), px, y(point.value));
    }
    ctx.stroke();
    if (!first.partial && !layout.allocation) {
      ctx.lineTo(x(last.time), bottom); ctx.lineTo(x(first.time), bottom);
      ctx.fillStyle = fill;
      ctx.globalAlpha = 0.18; ctx.fill(); ctx.globalAlpha = 1;
    }
  }
  return { left, right, top, bottom, x, y, time: (px: number) => start + (px - left) * (end - start) / (right - left) };
}
