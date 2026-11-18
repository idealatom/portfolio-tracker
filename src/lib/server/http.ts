import type { RefreshProblem } from '../shared/refresh-errors.ts';

/** A body larger than the reader allows. */
export class BodyTooLarge extends Error {
  constructor() { super('body_too_large'); }
}

/** A failure of an outside source, named by a code such as `stock_rate_limited`, with when to try again if it said. */
export class SourceError extends Error {
  constructor(public readonly code: string, public readonly retryAfter: string | null = null) { super(code); }
}

export async function readBoundedText(message: Response | Request, maxBytes: number): Promise<string> {
  if (Number(message.headers.get('content-length')) > maxBytes) throw new BodyTooLarge();
  if (!message.body) return '';
  const reader = message.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new BodyTooLarge();
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** The instant a `Retry-After` header names, in seconds or as a date, or null when it names none in the future. */
export function retryAfter(response: Response, now: Date): string | null {
  const value = response.headers.get('retry-after');
  const timestamp = value && /^\d+(?:\.\d+)?$/.test(value) ? now.getTime() + Number(value) * 1000 : Date.parse(value ?? '');
  return Number.isFinite(timestamp) && timestamp > now.getTime() && timestamp < 8.64e15 ? new Date(timestamp).toISOString() : null;
}

export interface JsonRequest {
  /** Prefix of the error codes: `<source>_unavailable`, `<source>_rate_limited` and `<source>_invalid_response`. */
  source: string;
  maxBytes: number;
  init?: RequestInit;
  /** Applies unless `init` brings its own signal. */
  timeoutMs?: number;
  /** Further attempts after a network failure, a server error or an interrupted body. */
  retries?: number;
  /** The code for a refused status other than a rate limit, when it is not `<source>_unavailable`. */
  status?: (status: number) => string | undefined;
  now?: Date;
}

/**
 * Reads JSON from an outside source and turns every way that can fail into a `SourceError` with the source's codes.
 * Redirects are refused, the body is bounded, and only a rate limit carries the source's `Retry-After`.
 */
export async function fetchJson(fetchImpl: typeof fetch, url: string, request: JsonRequest): Promise<unknown> {
  const { source, init = {}, retries = 0, now = new Date() } = request;
  const fail = (kind: string, after: string | null = null) => new SourceError(`${source}_${kind}`, after);
  for (let attempt = 0; ; attempt++) {
    const retry = attempt < retries;
    if (attempt) await new Promise(resolve => setTimeout(resolve, attempt * 250));
    let response: Response;
    try {
      response = await fetchImpl(url, { ...init, redirect: 'error', signal: init.signal ?? AbortSignal.timeout(request.timeoutMs ?? 15_000) });
    } catch {
      if (retry) continue;
      throw fail('unavailable');
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      if (response.status === 429) throw fail('rate_limited', retryAfter(response, now));
      const code = request.status?.(response.status);
      if (code) throw new SourceError(code, code.endsWith('_rate_limited') ? retryAfter(response, now) : null);
      if (retry && response.status >= 500) continue;
      throw fail('unavailable');
    }
    let body: string;
    try { body = await readBoundedText(response, request.maxBytes); }
    catch (error) {
      if (error instanceof BodyTooLarge) throw fail('invalid_response');
      if (retry) continue;
      throw fail('unavailable');
    }
    try { return JSON.parse(body); } catch { throw fail('invalid_response'); }
  }
}

/** `transport` with all its requests together limited to `milliseconds`; `signal` says when that time is up. */
export function withBudget(transport: typeof fetch, milliseconds: number): typeof fetch & { signal: AbortSignal } {
  const budget = AbortSignal.timeout(milliseconds);
  const limited: typeof fetch = (input, init) => transport(input, { ...init, signal: AbortSignal.any(init?.signal ? [budget, init.signal] : [budget]) });
  return Object.assign(limited, { signal: budget });
}

/** The refresh problem a failed source call leaves: the source's own code and retry time, or `fallback` for any other failure. */
export function sourceProblem(source: string, error: unknown, fallback: string, details: Pick<RefreshProblem, 'accountId' | 'symbol'> = {}): RefreshProblem {
  const known = error instanceof SourceError;
  return { source, ...details, code: known ? error.code : fallback, retryAfter: known ? error.retryAfter : null };
}

/** A JSON object, or the source's invalid-response error. */
export function jsonObject(value: unknown, source: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new SourceError(`${source}_invalid_response`);
  return value as Record<string, unknown>;
}
