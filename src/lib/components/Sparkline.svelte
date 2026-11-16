<script lang="ts">
  /**
   * Tiny value trend for table rows. The vertical scale spans at least `minSpan` of the average value, so a stablecoin's
   * hundredth-of-a-percent wobble stays flat while real moves fill the height. A dotted line marks the starting value,
   * and a gradient in the trend's colour fades from the line to the bottom.
   */
  let { points, width = 64, height = 22, minSpan = 0.02 }: { points: { at: string; value: number }[]; width?: number; height?: number; minSpan?: number } = $props();
  /** Each sparkline needs its own gradient id: a table draws many of them on one page. */
  const uid = $props.id();
  const fillId = `${uid}-fill`;
  const pad = 2;
  let geometry = $derived.by(() => {
    if (points.length < 2) return null;
    const start = Date.parse(points[0].at), duration = Math.max(1, Date.parse(points[points.length - 1].at) - start);
    const values = points.map(point => point.value);
    const low = Math.min(...values), high = Math.max(...values);
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    const span = Math.max(high - low, Math.abs(mean) * minSpan);
    const bottom = (high + low) / 2 - span / 2;
    const y = (value: number) => span === 0 ? height / 2 : pad + (1 - (value - bottom) / span) * (height - pad * 2);
    const path = points.map((point, index) => `${index ? 'L' : 'M'}${((Date.parse(point.at) - start) / duration * width).toFixed(1)} ${y(point.value).toFixed(1)}`).join(' ');
    const move = values[values.length - 1] - values[0];
    // A move under 0.1% of the starting value reads as flat, like the percentage beside it.
    const direction = Math.abs(move) < Math.abs(values[0]) * 0.001 ? 0 : Math.sign(move);
    // The line runs from x = 0 to x = width, so the fill closes along the bottom edge between those two points.
    return { path, area: `${path} L${width} ${height} L0 ${height} Z`, baseline: y(values[0]), direction };
  });
</script>

{#if geometry}
  <svg class="sparkline" class:up={geometry.direction > 0} class:down={geometry.direction < 0} viewBox={`-1 0 ${width + 2} ${height}`} {width} {height} aria-hidden="true">
    <defs>
      <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
        <stop class="fill-top" offset="0" stop-color="currentColor" />
        <stop offset="1" stop-color="currentColor" stop-opacity="0" />
      </linearGradient>
    </defs>
    <path class="area" d={geometry.area} fill={`url(#${fillId})`} />
    <line class="baseline" x1="0" x2={width} y1={geometry.baseline} y2={geometry.baseline} />
    <path class="line" d={geometry.path} />
  </svg>
{/if}

<style>
  .sparkline { display: block; overflow: visible; color: var(--trend-flat); }
  .sparkline.up { color: var(--accent); }
  .sparkline.down { color: var(--red); }
  .area { stroke: none; }
  /* A rising or falling trend gets a fuller fill than a flat grey one. */
  .fill-top { stop-opacity: .14; }
  .up .fill-top, .down .fill-top { stop-opacity: .3; }
  .line { fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linejoin: round; stroke-linecap: round; vector-effect: non-scaling-stroke; }
  .baseline { stroke: var(--trend-baseline); stroke-width: 1; stroke-dasharray: 2 2; vector-effect: non-scaling-stroke; }
</style>
