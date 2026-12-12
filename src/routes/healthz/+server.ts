import type { RequestHandler } from '@sveltejs/kit';
import { runtime } from '#lib/server/runtime.ts';

/** Probe the same database the API uses. Never expose connection details in the response. */
export const GET: RequestHandler = async () => {
  const server = await runtime();
  let ready = false;
  if (server) {
    try {
      const probe = { text: 'select 1', query_timeout: 750 };
      await server.pool.query(probe);
      ready = true;
    } catch { /* Database unavailable. The next probe checks for recovery. */ }
  }
  return new Response(null, { status: ready ? 204 : 503, headers: { 'cache-control': 'no-store' } });
};
