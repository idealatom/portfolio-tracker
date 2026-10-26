export const iconOrigins = ['https://static.debank.com', 'https://assets.coingecko.com', 'https://coin-images.coingecko.com', 'https://tokens.1inch.io', 'https://icons.duckduckgo.com', 'https://images.financialmodelingprep.com'] as const;

export function accountIconUrl(websiteUrl: unknown): string | null {
  if (typeof websiteUrl !== 'string' || websiteUrl.length > 2048) return null;
  try {
    const url = new URL(websiteUrl);
    return url.protocol === 'https:' && !url.username && !url.password ? `https://icons.duckduckgo.com/ip3/${encodeURIComponent(url.hostname)}.ico` : null;
  } catch { return null; }
}

export function safeIconUrl(value: string | null | undefined): string | null {
  if (typeof value !== 'string' || !value) return null;
  try {
    const url = new URL(value, 'https://static.debank.com');
    return url.protocol === 'https:' && !url.username && !url.password && iconOrigins.some((origin) => origin === url.origin) ? url.href : null;
  } catch { return null; }
}
