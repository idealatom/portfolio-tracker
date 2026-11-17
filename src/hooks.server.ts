import { building } from '$app/env';
import type { Handle, ServerInit } from '@sveltejs/kit/hooks';
import { runtime } from '#lib/server/runtime.ts';

/** Connects the database, applies its migrations and starts the schedule before the first request is served. */
export const init: ServerInit = async () => {
  if (!building) await runtime();
};

/** Headers for every response: nothing here is meant to be framed, sniffed or to leak its address to other sites. */
export const handle: Handle = async ({ event, resolve }) => {
  const response = await resolve(event);
  response.headers.set('x-content-type-options', 'nosniff');
  response.headers.set('referrer-policy', 'no-referrer');
  response.headers.set('x-frame-options', 'DENY');
  response.headers.set('permissions-policy', 'camera=(), microphone=(), geolocation=()');
  return response;
};
