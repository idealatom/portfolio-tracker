import { expect, it } from 'vitest';
import { historySegments, nearestPoint, priceTicks } from '#lib/components/history-plot.ts';

const hour = 3_600_000;
const point = (at: number, value: number | null = 100, partial = false) => ({ time: at * hour, value, partial });

it('breaks the line at unavailable values, quality changes and gaps over 36 hours', () => {
  const points = [point(0), point(36), point(37, null), point(38), point(39, 80, true), point(40, 90, true), point(41), point(78)];
  expect(historySegments(points)).toEqual([[points[0], points[1]], [points[3]], [points[4], points[5]], [points[6]], [points[7]]]);
});

it('keeps all observations available for a tooltip, including singletons and both ends', () => {
  const rows = [point(0), point(1), point(20), point(50)];
  expect(nearestPoint(rows, -hour)).toBe(0);
  expect(nearestPoint(rows, 2 * hour)).toBe(1);
  expect(nearestPoint(rows, 19 * hour)).toBe(2);
  expect(nearestPoint(rows, 100 * hour)).toBe(3);
  expect(nearestPoint([point(2)], 0)).toBe(0);
});

it.each([[0,0],[-50,-50],[-1000, 0], [0.0005, 0.0008], [561810, 646756], [101, 101]])('scales the price axis for %s to %s', (min, max) => {
  const ticks = priceTicks(min, max);
  expect(ticks.length).toBeGreaterThan(1);
  expect(ticks.length).toBeLessThanOrEqual(8);
  expect(ticks[0]).toBeLessThanOrEqual(min);
  expect(ticks.at(-1)).toBeGreaterThanOrEqual(max);
  expect(ticks.every((n, i) => Number.isFinite(n) && (!i || n > ticks[i-1]))).toBe(true);
});
