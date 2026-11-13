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

/** A small uploaded icon stored with the position as a base64 PNG, JPEG or WebP data URL. */
export const CUSTOM_ICON_MAX_LENGTH = 40_000;
export function customIconUrl(value: string | null | undefined): string | null {
  return typeof value === 'string' && value.length <= CUSTOM_ICON_MAX_LENGTH && /^data:image\/(?:png|jpeg|webp);base64,[a-z\d+/]+={0,2}$/i.test(value) ? value : null;
}
