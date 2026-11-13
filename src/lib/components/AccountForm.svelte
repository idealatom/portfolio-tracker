<script lang="ts">
  import { untrack } from 'svelte';
  import { evaluatePortfolio, validateAccount } from '#lib/domain/index.ts';
  import type { Account, PortfolioData } from '#lib/domain/types.ts';
  import { accountLabels, checkedAt, englishValidation, estimateMoney, localDay } from './display';
  import AccountName from './AccountName.svelte';
  let { account, data, ownerId, busy, offline = false, onsave, oncancel }: { account?: Account; data: PortfolioData; ownerId: string; busy: boolean; offline?: boolean; onsave: (account: Account) => Promise<void>; oncancel: () => void } = $props();
  const initial = untrack(() => ({ account, ownerId }));
  let draft = $state<Account>(initial.account ? { ...initial.account } : { id: crypto.randomUUID(), ownerId: initial.ownerId, name: '', kind: 'bank', address: null, valuationMode: 'detailed', source: 'manual', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: false, stale: false, archived: false, version: 0 });
  let confirmed = $state(false);
  let error = $state('');
  let checkedOn = $state(localDay(initial.account?.totalObservedAt));
  const namePlaceholders: Record<Account['kind'], string> = { bank: 'e.g. Wio Bank', broker: 'e.g. Interactive Brokers', exchange: 'e.g. Binance', evm: 'e.g. Main wallet', other: 'e.g. AngelList' };
  let changingMode = $derived(!!account && (draft.valuationMode !== account.valuationMode || draft.source !== account.source));
  let current = $derived(evaluatePortfolio(data));
  let proposed = $derived.by(() => {
    if (!changingMode || !checkedOn) return null;
    const next = { ...draft, totalObservedAt: checkedAt(checkedOn, initial.account?.totalObservedAt) };
    return validateAccount(next, data.accounts).length ? null : evaluatePortfolio({ ...data, accounts: [...data.accounts.filter((item) => item.id !== draft.id), next] });
  });

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    error = '';
    const next = { ...draft, address: draft.kind === 'evm' ? draft.address : null, totalObservedAt: draft.valuationMode === 'account_total' && draft.source === 'manual' ? checkedAt(checkedOn, initial.account?.totalObservedAt) : draft.totalObservedAt };
    const issues = validateAccount(next, data.accounts);
    if (issues.length) { error = issues.map((issue) => issue.message).join(' '); return; }
    try { await onsave(next); } catch (cause) { error = cause instanceof Error ? cause.message : 'The account could not be saved.'; }
  }
</script>

{#snippet choice(name: string, legend: string, options: [string, string][], value: string, onpick: (value: string) => void, disabled = false)}
  <fieldset class="segmented-field" {disabled}>
    <legend>{legend}</legend>
    <div class="segmented" role="radiogroup" aria-label={legend}>
      {#each options as [optionValue, label]}<label><input type="radio" {name} value={optionValue} checked={value === optionValue} onchange={() => onpick(optionValue)} /><span>{label}</span></label>{/each}
    </div>
  </fieldset>
{/snippet}

<form onsubmit={submit} oninvalidcapture={englishValidation} oninput={englishValidation} class="form-stack">
  {@render choice('account-kind', 'Account type', Object.entries(accountLabels), draft.kind, (value) => draft.kind = value as Account['kind'], !!account)}
  <label>Account name<input bind:value={draft.name} maxlength="120" required placeholder={namePlaceholders[draft.kind]} autocomplete="off" /></label>
  {#if draft.kind === 'evm'}
    <label>Public EVM address<input value={draft.address ?? ''} oninput={(event) => draft.address = event.currentTarget.value} required pattern={'0x[a-fA-F0-9]{40}'} placeholder="0x…" spellcheck="false" autocomplete="off" class="monospace" disabled={!!account} /><small>Read-only tracking. Never enter a seed phrase or private key.</small></label>
    {#if draft.address}<a class="text-link" href={`https://debank.com/profile/${encodeURIComponent(draft.address)}`} target="_blank" rel="noopener noreferrer">Open public DeBank portfolio ↗</a>{/if}
    {@render choice('account-source', 'Data source', [['manual', 'Manual'], ['debank', 'DeBank sync']], draft.source, (value) => draft.source = value as Account['source'])}
    {#if draft.source === 'debank'}<p class="field-note">Syncs automatically once a day. If a sync fails, the last confirmed value stays visible.</p>{/if}
    {@render choice('account-valuation', 'Valuation method', [['detailed', 'Sum of positions'], ['account_total', 'One net value']], draft.valuationMode, (value) => draft.valuationMode = value as Account['valuationMode'])}
    {#if draft.valuationMode === 'account_total' && draft.source === 'manual'}
      <div class="form-grid">
        <label>Net value (USD)<input inputmode="decimal" value={draft.totalValueUsd ?? ''} oninput={(event) => draft.totalValueUsd = event.currentTarget.value || null} required placeholder="0.00" /></label>
        <label>Checked on<input type="date" bind:value={checkedOn} max={localDay()} required /></label>
      </div>
      <p class="field-note">Includes debt. Positions in this wallet become a breakdown and are not added again.</p>
    {:else if draft.valuationMode === 'account_total'}<p class="field-note">The net value comes from DeBank. Switch to Manual to enter it yourself.</p>{:else}<p class="field-note">Each position counts once. A DeBank total is only used as a reference.</p>{/if}
  {/if}
  <label>Website for account icon<input type="url" value={draft.websiteUrl ?? ''} oninput={(event) => draft.websiteUrl = event.currentTarget.value.trim() || null} maxlength="2048" placeholder="Optional — e.g. https://wio.io" /></label>
  {#if draft.websiteUrl}<span class="field-note icon-preview">Icon preview: <AccountName account={draft} /></span>{:else}<small class="field-note">Only the hostname is sent to the icon service.</small>{/if}
  {#if changingMode}
    <div class="notice warning"><strong>Confirm valuation change</strong><p>Portfolio before: {estimateMoney(current.valueUsd, current)}<br />Portfolio after: {estimateMoney(proposed?.valueUsd ?? null, proposed ?? undefined)}</p><label class="check-label"><input type="checkbox" bind:checked={confirmed} />I understand that this changes which values are included.</label></div>
  {/if}
  {#if offline}<p class="notice warning" role="status">You’re offline. Reconnect before saving.</p>{/if}
  {#if error}<p class="form-error" role="alert">{error}</p>{/if}
  <div class="form-actions"><button type="button" class="button secondary" onclick={oncancel}>Cancel</button><button class="button primary" disabled={busy || offline || (changingMode && !confirmed)}>{busy ? 'Saving…' : account ? 'Save account' : 'Add account'}</button></div>
</form>

<style>
  .field-note { font-size: 12px; color: var(--muted); line-height: 1.55; margin-top: -8px; }
  .icon-preview { display: inline-flex; align-items: center; gap: 8px; }
</style>
