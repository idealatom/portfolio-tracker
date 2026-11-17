import type { RequestHandler } from '@sveltejs/kit';
import { serve } from '#lib/server/runtime.ts';

/** The MCP endpoint for AI agents: `/mcp` with a bearer token, or `/mcp/<token>` for clients that take only a URL. */
export const fallback: RequestHandler = ({ request }) => serve(request);
