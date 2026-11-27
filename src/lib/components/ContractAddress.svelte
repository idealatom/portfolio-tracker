<script lang="ts">
  import { hint } from './hint';
  import { chainById } from '#lib/catalog.ts';
  import { checksumAddress } from '#lib/domain/index.ts';
  let { address, chainId }: { address: string; chainId: string | null } = $props();
  let chain = $derived(chainById(chainId));
  let full = $derived(checksumAddress(address));
  let copiedAddress = $state<string | null>(null);
  let copied = $derived(copiedAddress === full);
  let error = $state('');
</script>

<span class="contract-address">
  {#if chain}<a class="address" href={`${chain.tokenExplorer}${full}`} target="_blank" rel="noopener noreferrer" {@attach hint(`${chain.name} explorer · ${full}`)}>{full}</a>{:else}<span class="address" {@attach hint(full)}>{full}</span>{/if}
  <button type="button" class="copy-address" aria-label={copied ? 'Address copied' : 'Copy contract address'} {@attach hint(copied ? 'Copied' : 'Copy address')} onclick={async () => { error = ''; const value = full; try { await navigator.clipboard.writeText(value); copiedAddress = value; } catch { error = 'Could not copy. Select the address to copy it manually.'; } }}>{copied ? '✓' : '⧉'}</button>
  {#if error}<small role="alert">{error}</small>{/if}
</span>
