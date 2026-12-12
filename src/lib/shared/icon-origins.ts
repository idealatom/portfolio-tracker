const duckDuckGo = 'https://icons.duckduckgo.com';
const google = 'https://t1.gstatic.com';
export const ownItIconOrigin = 'https://ownitmarkets.com';
export const iconOrigins = ['https://static.debank.com', 'https://assets.coingecko.com', 'https://coin-images.coingecko.com', 'https://tokens.1inch.io', duckDuckGo, google, 'https://images.financialmodelingprep.com', ownItIconOrigin] as const;

/** Hostname of an HTTPS website; only it is sent to the favicon services. */
function websiteHost(websiteUrl: unknown): string | null {
  if (typeof websiteUrl !== 'string' || websiteUrl.length > 2048) return null;
  try {
    const url = new URL(websiteUrl);
    return url.protocol === 'https:' && !url.username && !url.password ? url.hostname : null;
  } catch { return null; }
}

export const isWebsiteUrl = (value: unknown) => websiteHost(value) !== null;

/** Favicon candidates for a website: DuckDuckGo first, Google for sites it does not know. */
export function websiteIconUrls(websiteUrl: unknown): string[] {
  const host = websiteHost(websiteUrl);
  return host ? [`${duckDuckGo}/ip3/${encodeURIComponent(host)}.ico`, `${google}/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&size=64&url=${encodeURIComponent(`http://${host}`)}`] : [];
}

/** Favicon services answer unknown sites with a generic image instead of an error: 48 px from DuckDuckGo, a 16 px globe from Google. */
export function isPlaceholderIcon(url: string, width: number, height: number) {
  return url.startsWith(`${duckDuckGo}/`) ? width === 48 && height === 48 : url.startsWith(`${google}/`) && width <= 16;
}

export function safeIconUrl(value: string | null | undefined): string | null {
  if (typeof value !== 'string' || !value) return null;
  try {
    const url = new URL(value, 'https://static.debank.com');
    if (url.origin === ownItIconOrigin && (!/^\/images\/(?:[\da-f-]{36}|[a-z0-9-]{1,90}-light-[a-f0-9]{12})\.png$/i.test(url.pathname) || url.search || url.hash)) return null;
    return url.protocol === 'https:' && !url.username && !url.password && iconOrigins.some((origin) => origin === url.origin) ? url.href : null;
  } catch { return null; }
}
