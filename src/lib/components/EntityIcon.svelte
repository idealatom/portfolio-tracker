<script lang="ts">
  import type { Instrument } from '#lib/domain/types.ts';
  import { safeIconUrl } from '#lib/shared/icon-origins.ts';
  import { nativeTokens, networkIcons, tokenIcons } from './icons';

  let { label, url, chainId, instrument }: { label: string; url?: string | null; chainId?: string | null; instrument?: Instrument } = $props();
  let failed = $state<string[]>([]);
  let sources = $derived.by(() => {
    const providerId = instrument?.native ? nativeTokens[instrument.chainId ?? ''] : instrument?.provider?.toLowerCase() === 'coingecko' ? instrument.providerId : null;
    const svg = instrument ? tokenIcons[providerId ?? ''] : networkIcons[chainId ?? ''];
    const contractIcon = instrument?.chainId === '1' && /^0x[\da-f]{40}$/i.test(instrument.contractAddress ?? '') ? `https://tokens.1inch.io/${instrument.contractAddress!.toLowerCase()}.png` : null;
    const stockIcon = instrument && ['equity', 'fund'].includes(instrument.assetType) && instrument.symbol.trim() ? `https://images.financialmodelingprep.com/symbol/${encodeURIComponent(instrument.symbol.trim().toUpperCase())}.png` : null;
    return [safeIconUrl(url), safeIconUrl(instrument?.iconUrl), stockIcon, contractIcon, svg ? `data:image/svg+xml,${encodeURIComponent(svg)}` : null].filter((source): source is string => !!source);
  });
  let source = $derived(sources.find((url) => !failed.includes(url)));
</script>

<span class="entity-icon" aria-hidden="true">
  {#if source}<img src={source} alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror={() => { if (source) failed = [...failed, source]; }} />
  {:else}{label.slice(0, 2).toUpperCase()}{/if}
</span>
