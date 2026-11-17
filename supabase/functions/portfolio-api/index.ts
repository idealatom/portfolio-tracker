import { createHandler } from '../../../src/lib/server/api.ts';

const required = (name: string) => {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
};

const supabaseKey = (kind: 'PUBLISHABLE' | 'SECRET', legacyName: string) => {
  const name = `SUPABASE_${kind}_KEYS`;
  const raw = Deno.env.get(name);
  if (!raw) return required(legacyName);
  let keys: unknown;
  try {
    keys = JSON.parse(raw);
    if (!keys || typeof keys !== 'object' || Array.isArray(keys)) throw new Error();
  }
  catch { throw new Error(`Invalid environment variable: ${name}. Expected a JSON key dictionary.`); }
  const value = (keys as Record<string, unknown>).default;
  if (value === undefined) return required(legacyName);
  if (typeof value !== 'string' || !value.startsWith(`sb_${kind.toLowerCase()}_`)) throw new Error(`Invalid default key in environment variable: ${name}`);
  return value;
};

const binance = {
  ownerId: Deno.env.get('PORTFOLIO_BINANCE_OWNER_ID'),
  apiKey: Deno.env.get('PORTFOLIO_BINANCE_API_KEY'),
  secret: Deno.env.get('PORTFOLIO_BINANCE_SECRET')
};

Deno.serve(createHandler({
  binance: binance.ownerId && binance.apiKey && binance.secret
    ? { ownerId: binance.ownerId, apiKey: binance.apiKey, secret: binance.secret } : undefined,
  supabaseUrl: required('SUPABASE_URL'),
  anonKey: supabaseKey('PUBLISHABLE', 'SUPABASE_ANON_KEY'),
  serviceRoleKey: supabaseKey('SECRET', 'SUPABASE_SERVICE_ROLE_KEY'),
  allowedOrigin: required('APP_ORIGIN'),
  cronSecret: required('CRON_SECRET'),
  cloudflareAccountId: Deno.env.get('CLOUDFLARE_ACCOUNT_ID'),
  cloudflareApiToken: Deno.env.get('CLOUDFLARE_BROWSER_TOKEN'),
  debankImportVerified: Deno.env.get('DEBANK_IMPORT_VERIFIED') === 'true'
}));
