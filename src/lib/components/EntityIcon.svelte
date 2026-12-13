<script lang="ts">
  import type { Instrument } from '#lib/domain/types.ts';
  import { isPlaceholderIcon, safeIconUrl, websiteIconUrls } from '#lib/shared/icon-origins.ts';
  import type { IconFallback } from './display';
  import { nativeTokens, networkIcons, tokenIcons } from './icons';

  /** A chosen website's favicon comes first, then the automatic logo, then the fallback (such as a wallet's address icon) or initials. */
  /** `logo` is a bundled SVG, such as Bitcoin's mark, shown when no website icon is chosen. */
  let { label, url, website, chainId, instrument, fallback, logo }: { label: string; url?: string | null; website?: string | null; chainId?: string | null; instrument?: Instrument; fallback?: IconFallback | null; logo?: string | null } = $props();
  let failed = $state<string[]>([]);
  let light = $state<string[]>([]);
  const logoService = 'https://images.financialmodelingprep.com/';
  let sources = $derived.by(() => {
    const provider = instrument?.provider?.toLowerCase();
    const providerId = instrument?.providerId;
    const coinId = provider === 'coingecko' ? providerId
      : provider === 'defillama' && providerId?.startsWith('coingecko:') ? providerId.slice('coingecko:'.length) : null;
    const nativeId = instrument?.native ? nativeTokens[instrument.chainId ?? ''] : undefined;
    const svg = logo ?? (instrument ? tokenIcons[nativeId ?? coinId ?? ''] : networkIcons[chainId ?? '']);
    const contractIcon = instrument?.chainId === '1' && /^0x[\da-f]{40}$/i.test(instrument.contractAddress ?? '') ? `https://tokens.1inch.io/${instrument.contractAddress!.toLowerCase()}.png` : null;
    const stockIcon = instrument && (!providerId || providerId === instrument.symbol) && ['equity', 'fund'].includes(instrument.assetType) && instrument.symbol.trim() ? `${logoService}symbol/${encodeURIComponent(instrument.symbol.trim().toUpperCase())}.png` : null;
    return [...websiteIconUrls(website), safeIconUrl(url), safeIconUrl(instrument?.iconUrl), stockIcon, contractIcon, svg ? `data:image/svg+xml,${encodeURIComponent(svg)}` : null].filter((source): source is string => !!source);
  });
  let source = $derived(sources.find((url) => !failed.includes(url)));
  // Numeric tickers such as 688801.SS make poor initials; use the first letters of the name instead.
  let initials = $derived(fallback?.text ?? (/^[a-z]/i.test(label) ? label : label.replace(/^[^a-z]+/i, '') || label).slice(0, 2).toUpperCase());

  /** True for a mostly white logo on a transparent background, which disappears on the light icon chip. */
  function lightLogo(image: HTMLImageElement) {
    try {
      const size = 24;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) return false;
      context.drawImage(image, 0, 0, size, size);
      const { data } = context.getImageData(0, 0, size, size);
      let weight = 0, brightness = 0;
      for (let index = 0; index < data.length; index += 4) {
        const alpha = data[index + 3] / 255;
        if (alpha < 0.1) continue;
        weight += alpha;
        brightness += alpha * (0.2126 * data[index] + 0.7152 * data[index + 1] + 0.0722 * data[index + 2]) / 255;
      }
      return weight > 0 && weight < size * size * 0.85 && brightness / weight > 0.85;
    } catch { return false; }
  }

  function loaded(image: HTMLImageElement) {
    if (!source) return;
    if (isPlaceholderIcon(source, image.naturalWidth, image.naturalHeight)) failed = [...failed, source];
    else if (source.startsWith(logoService) && lightLogo(image)) light = [...light, source];
  }
</script>

<span class="entity-icon" class:light-logo={!!source && light.includes(source)} class:wallet-icon={!source && !!fallback} style:background={source ? undefined : fallback?.color} aria-hidden="true">
  {#if source}<img src={source} alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" crossorigin={source.startsWith(logoService) ? 'anonymous' : undefined}
    onload={(event) => loaded(event.currentTarget as HTMLImageElement)}
    onerror={() => { if (source) failed = [...failed, source]; }} />
  {:else}<span class="icon-text">{initials}</span>{/if}
</span>
