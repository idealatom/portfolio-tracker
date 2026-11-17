import type { RequestHandler } from '@sveltejs/kit';
import { serve } from '#lib/server/runtime.ts';

/** The app's API: one POST endpoint that takes an action. */
export const fallback: RequestHandler = ({ request, getClientAddress }) => serve(request, getClientAddress());
