import { expect, it, vi } from 'vitest';
import { GET } from '../../src/routes/healthz/+server.ts';

const runtime = vi.hoisted(() => vi.fn());
vi.mock('#lib/server/runtime.ts', () => ({ runtime }));

it('reports a database outage, then recovers on the next successful query', async () => {
  const check = () => GET({} as Parameters<typeof GET>[0]);
  const query = vi.fn().mockRejectedValueOnce(new Error('private connection details')).mockResolvedValue({ rows: [{}] });
  runtime.mockResolvedValueOnce(null).mockResolvedValue({ pool: { query } });
  expect((await check()).status).toBe(503);
  const down = await check();
  expect(down.status).toBe(503);
  expect(await down.text()).toBe('');
  expect(down.headers.get('cache-control')).toBe('no-store');
  expect((await check()).status).toBe(204);
  expect(query).toHaveBeenCalledTimes(2);
});
