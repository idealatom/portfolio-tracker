import type { RequestHandler } from '@sveltejs/kit';

/** Answers once the server has started, which it does only after the database is connected and migrated. */
export const GET: RequestHandler = () => new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
