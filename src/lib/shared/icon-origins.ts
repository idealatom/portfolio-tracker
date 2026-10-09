export const iconOrigins = ['https://static.debank.com', 'https://assets.coingecko.com', 'https://coin-images.coingecko.com', 'https://tokens.1inch.io'] as const;

export function safeIconUrl(value: string | null | undefined): string | null {
  if (typeof value !== 'string' || !value) return null;
  try {
    const url = new URL(value, 'https://static.debank.com');
    return url.protocol === 'https:' && !url.username && !url.password && iconOrigins.some((origin) => origin === url.origin) ? url.href : null;
  } catch { return null; }
}
