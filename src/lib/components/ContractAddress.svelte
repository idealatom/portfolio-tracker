<script lang="ts">
  import { chainById } from '#lib/catalog.ts';
  import { checksumAddress } from '#lib/domain/index.ts';
  let { address, chainId, compact = false }: { address: string; chainId: string | null; compact?: boolean } = $props();
  let chain = $derived(chainById(chainId));
  let full = $derived(checksumAddress(address));
  let label = $derived(compact ? `${full.slice(0, 6)}…${full.slice(-4)}` : full);
  let copiedAddress = $state<string | null>(null);
  let copied = $derived(copiedAddress === full);
  let error = $state('');
</script>

<span class="contract-address" class:compact>
  {#if chain}<a class="address" href={`${chain.tokenExplorer}${full}`} target="_blank" rel="noopener noreferrer" title={`${chain.name} explorer · ${full}`}>{label}</a>{:else}<span class="address" title={full}>{label}</span>{/if}
  <button type="button" class="copy-address" aria-label={copied ? 'Address copied' : 'Copy contract address'} title={copied ? 'Copied' : 'Copy address'} onclick={async () => { error = ''; const value = full; try { await navigator.clipboard.writeText(value); copiedAddress = value; } catch { error = 'Could not copy. Select the address to copy it manually.'; } }}>{copied ? '✓' : '⧉'}</button>
  {#if error}<small role="alert">{error}</small>{/if}
</span>
