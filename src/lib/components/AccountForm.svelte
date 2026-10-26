<script lang="ts">
  import { untrack } from 'svelte';
  import { evaluatePortfolio, validateAccount } from '#lib/domain/index.ts';
  import type { Account, PortfolioData } from '#lib/domain/types.ts';
  import { accountLabels, dateInput, estimateMoney, englishValidation } from './display';
  import SearchSelect from './SearchSelect.svelte';
  import AccountName from './AccountName.svelte';
  import DecimalInput from './DecimalInput.svelte';
  let { account, data, ownerId, busy, offline = false, onsave, oncancel, dirty = $bindable(false) }: { account?: Account; data: PortfolioData; ownerId: string; busy: boolean; offline?: boolean; onsave: (account: Account) => Promise<void>; oncancel: () => void; dirty?: boolean } = $props();
  const initial = untrack(() => ({ account, ownerId }));
  let draft = $state<Account>(initial.account ? { ...initial.account } : { id: crypto.randomUUID(), ownerId: initial.ownerId, name: '', kind: 'bank', address: null, valuationMode: 'detailed', source: 'manual', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: false, stale: false, archived: false, version: 0 });
  let confirmed = $state(false);
  let error = $state('');
  let observed = $state(dateInput(initial.account?.totalObservedAt));
  const initialFields = untrack(() => JSON.stringify([draft, observed]));
  $effect(() => { dirty = JSON.stringify([draft, observed]) !== initialFields; });
  let changingMode = $derived(!!account && (draft.valuationMode !== account.valuationMode || draft.source !== account.source));
  let current = $derived(evaluatePortfolio(data));
  let proposed = $derived.by(() => {
    if (!changingMode || !observed || !Number.isFinite(Date.parse(observed + 'Z'))) return null;
    const next = { ...draft, totalObservedAt: new Date(observed + 'Z').toISOString() };
    return validateAccount(next, data.accounts).length ? null : evaluatePortfolio({ ...data, accounts: [...data.accounts.filter((item) => item.id !== draft.id), next] });
  });

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    error = '';
    const next = { ...draft, address: draft.kind === 'evm' ? draft.address : null, totalObservedAt: draft.valuationMode === 'account_total' && draft.source === 'manual' ? new Date(observed + 'Z').toISOString() : draft.totalObservedAt };
    const issues = validateAccount(next, data.accounts);
    if (issues.length) { error = issues.map((issue) => issue.message).join(' '); return; }
    try { await onsave(next); } catch (cause) { error = cause instanceof Error ? cause.message : 'The account could not be saved.'; }
  }
</script>

<form onsubmit={submit} oninvalidcapture={englishValidation} oninput={englishValidation} class="form-stack">
  <label>Account name<input bind:value={draft.name} maxlength="120" required placeholder="Bank, broker or wallet name" autocomplete="off" /></label>
  <label>Website for account icon<input type="url" value={draft.websiteUrl ?? ''} oninput={(event) => draft.websiteUrl = event.currentTarget.value.trim() || null} maxlength="2048" placeholder="https://wio.io" /></label>
  <small class="muted">Optional. Uses the site's favicon; only its hostname is sent to the icon provider.</small>
  {#if draft.websiteUrl}<AccountName account={draft} />{/if}
  <SearchSelect label="Account type" bind:value={draft.kind} disabled={!!account} options={Object.entries(accountLabels).map(([value, label]) => ({ value: value as Account['kind'], label }))} />
  {#if draft.kind === 'evm'}
    <label>Public EVM address<input value={draft.address ?? ''} oninput={(event) => draft.address = event.currentTarget.value} required pattern={'0x[a-fA-F0-9]{40}'} placeholder="0x…" spellcheck="false" autocomplete="off" class="monospace" disabled={!!account} /><small>Read-only tracking. Never enter a seed phrase or private key.</small></label>
    {#if draft.address}<a class="text-link" href={`https://debank.com/profile/${encodeURIComponent(draft.address)}`} target="_blank" rel="noopener noreferrer">Open public DeBank portfolio ↗</a>{/if}
    <SearchSelect label="Data source" bind:value={draft.source} options={[{ value: 'manual', label: 'Manual confirmation' }, { value: 'debank', label: 'DeBank browser sync' }]} />
    {#if draft.source === 'debank'}<p class="notice">DeBank sync depends on source availability and the free browser budget. The last confirmed value stays visible if a sync fails.</p>{/if}
    <SearchSelect label="Valuation method" bind:value={draft.valuationMode} options={[{ value: 'detailed', label: 'Sum of individual positions' }, { value: 'account_total', label: 'One net value for this address' }]} />
    {#if draft.valuationMode === 'account_total' && draft.source === 'manual'}
      <label>Net value (USD)<DecimalInput bind:value={draft.totalValueUsd} required allowNegative /><small>Includes debt. Individual positions are a breakdown and are not added again.</small></label>
      <label>Observed at (UTC)<input type="datetime-local" bind:value={observed} required /></label>
    {:else if draft.valuationMode === 'account_total'}<p class="notice">The account’s net value comes from DeBank. Switch to manual confirmation to enter a value yourself.</p>{:else}<p class="muted">Each independent position contributes once. An optional DeBank total is only a reconciliation reference.</p>{/if}
  {/if}
  {#if changingMode}
    <div class="notice warning"><strong>Confirm valuation change</strong><p>Portfolio before: {estimateMoney(current.valueUsd, current)}<br />Portfolio after: {estimateMoney(proposed?.valueUsd ?? null, proposed ?? undefined)}</p><label class="check-label"><input type="checkbox" bind:checked={confirmed} />I understand that this changes which values are included.</label></div>
  {/if}
  {#if offline}<p class="notice warning" role="status">You’re offline. Reconnect before saving.</p>{/if}
  {#if error}<p class="form-error" role="alert">{error}</p>{/if}
  <div class="form-actions"><button type="button" class="button secondary" onclick={oncancel}>Cancel</button><button class="button primary" disabled={busy || offline || (changingMode && !confirmed)}>{busy ? 'Saving…' : account ? 'Save account' : 'Add account'}</button></div>
</form>
