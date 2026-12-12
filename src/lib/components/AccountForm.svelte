<script lang="ts">
  import { BITCOIN_FORMATS, bitcoinAccountKey, bitcoinFormatLabels, type BitcoinScanMode } from '#lib/domain/bitcoin.ts';
  import { untrack } from 'svelte';
  import { accountWithAddress, accountsWithSameName, canSyncWallet, duplicateAddressMessage, evaluatePortfolio, isSynced, switchBalanceSource, SYNC_SOURCES, syncSourceFor, validateAccount } from '#lib/domain/index.ts';
  import { portfolio } from '#lib/client/portfolio.svelte.ts';
  import { toasts } from '#lib/client/toasts.svelte.ts';
  import type { Account, PortfolioData } from '#lib/domain/types.ts';
  import { defaultJurisdiction } from '#lib/domain/jurisdictions.ts';
  import { accountLabels, checkedAt, englishValidation, estimateMoney, localDay, walletIcon } from './display';
  import { tokenIcons } from './icons';
  import { accountKey } from './account-rows.ts';
  import JurisdictionField from './JurisdictionField.svelte';
  import WebsiteIconField from './WebsiteIconField.svelte';
  import DecimalInput from './DecimalInput.svelte';
  import CopyButton from './CopyButton.svelte';
  type Credentials = { binanceCredentials?: { apiKey: string; secret: string }; ownitCredentials?: { requestId: string; link: string } };
  let { account, initialKind = 'bank', data, ownerId, busy, offline = false, onsave, oncancel, dirty = $bindable(false) }: { account?: Account; initialKind?: Account['kind']; data: PortfolioData; ownerId: string; busy: boolean; offline?: boolean; onsave: (account: Account, credentials: Credentials) => Promise<void>; oncancel: () => void; dirty?: boolean } = $props();
  const initial = untrack(() => ({ account, ownerId, kind: initialKind }));
  let draft = $state<Account>(initial.account ? { ...initial.account } : { id: crypto.randomUUID(), ownerId: initial.ownerId, name: '', kind: initial.kind, address: null, valuationMode: 'detailed', source: 'manual', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: false, stale: false, archived: false, version: 0 });
  const atLimit = untrack(() => { const limit = portfolio.debank?.walletLimit ?? null; return limit !== null && data.accounts.filter(canSyncWallet).length >= limit; });
  let matchingAddress = $derived(accountWithAddress(draft, data.accounts));
  let matchingNames = $derived(accountsWithSameName(draft, data.accounts));
  let confirmed = $state(false);
  let bitcoinXpub = $state('');
  let bitcoinScanMode = $state<BitcoinScanMode>('auto');
  let bitcoinKeyInfo = $derived.by(() => {
    const input = bitcoinXpub.trim();
    if (draft.kind !== 'bitcoin' || account || input.length < 111) return null;
    try { return { parsed: bitcoinAccountKey(input), error: null }; }
    catch (cause) { return { parsed: null, error: (cause as Error).message }; }
  });
  let apiKey = $state('');
  let apiSecret = $state('');
  let email = $state('');
  let link = $state('');
  let requestId = $state('');
  let sending = $state(false);
  let emailInput = $state<HTMLInputElement>();
  let ownitConnected = $derived(!!account?.ownitId && account.source === 'ownit');
  async function sendLink() {
    if (!emailInput?.reportValidity() || !email.trim() || sending) return;
    sending = true;
    requestId = link = '';
    try { requestId = await portfolio.sendOwnItLink(draft.id, email.trim()); }
    catch (cause) { toasts.error(cause instanceof Error ? cause.message : 'Try again.', { title: 'Could not send link' }); }
    finally { sending = false; }
  }
  function chooseKind(value: string) {
    if (value === draft.kind) return;
    const source = value === 'bitcoin' ? 'bitcoin' : value === 'a2dao' && !portfolio.demo ? 'ownit' : 'manual';
    Object.assign(draft, { kind: value as Account['kind'], address: null, source, valuationMode: 'detailed', totalValueUsd: null });
    apiKey = apiSecret = email = requestId = link = '';
  }
  let sync = $derived(syncSourceFor(draft.kind));
  let syncOffered = $derived(!((sync === 'binance' || sync === 'ownit') && portfolio.demo));
  /** Every account with a sync chooses its balance source the same way: by hand, or from that sync. */
  function chooseSource(value: string) {
    draft.source = value as Account['source'];
    // A sync values the account by what it finds.
    if (value !== 'manual') Object.assign(draft, { valuationMode: 'detailed', totalValueUsd: null });
    else {
      apiKey = apiSecret = email = requestId = link = '';
      delete draft.ownitId;
    }
  }
  /** A metered renderer syncs a limited number of DeBank wallets; a new one past the limit stays manual. */
  let noDeBankSlot = $derived(draft.source === 'debank' && initial.account?.source !== 'debank' && atLimit);
  let wallet = $derived(draft.kind === 'evm' || draft.kind === 'bitcoin');
  let savedKey = $derived(account ? accountKey(account) : null);
  const saveError = (message: string) => toasts.error(message, { title: 'Account could not be saved' });
  /** Why an existing wallet's address or key stays as it is, and what to do instead. */
  const fixedKey = (what: string) => `The ${what} can’t be changed: the wallet’s balances and history belong to it. To track another one, add a new account and archive this one.`;
  let checkedOn = $state(localDay(initial.account?.totalObservedAt));
  const namePlaceholders: Record<Account['kind'], string> = { bank: 'e.g. Wio Bank', broker: 'e.g. Interactive Brokers', exchange: 'e.g. Binance', evm: 'e.g. Main wallet', bitcoin: 'e.g. Bitcoin savings', a2dao: 'e.g. OwnIt IPOs', other: 'e.g. AngelList' };
  const initialFields = untrack(() => JSON.stringify([draft, checkedOn, bitcoinXpub, bitcoinScanMode, apiKey, apiSecret, email, link]));
  // A new account counts as a draft once something is typed into it; picking its type alone is not worth asking about.
  $effect(() => {
    dirty = initial.account ? JSON.stringify([draft, checkedOn, bitcoinXpub, bitcoinScanMode, apiKey, apiSecret, email, link]) !== initialFields
      : !!(draft.name.trim() || draft.address || bitcoinXpub.trim() || apiKey || apiSecret || email || link || draft.jurisdiction || draft.websiteUrl || draft.totalValueUsd);
  });
  let changingMode = $derived(!!account && (draft.valuationMode !== account.valuationMode || draft.source !== account.source));
  let current = $derived(evaluatePortfolio(data));
  /** The portfolio after saving, by the same rule the server applies when the balance source changes. */
  let proposed = $derived.by(() => {
    if (!changingMode || !account || !checkedOn) return null;
    const next = { ...draft, totalObservedAt: draft.valuationMode === 'account_total' && draft.source === 'manual' ? checkedAt(checkedOn, initial.account?.totalObservedAt) : draft.totalObservedAt };
    if (validateAccount(next, data.accounts).length) return null;
    const after = { ...data, accounts: data.accounts.map((item) => item.id === next.id ? next : item), positions: [...data.positions] };
    switchBalanceSource(after, account, next, new Date().toISOString());
    return evaluatePortfolio(after);
  });
  let openPositions = $derived(account ? data.positions.filter((position) => position.accountId === account.id && !position.closed) : []);
  /** What a change of balance source does to the account's positions. */
  let sourceChange = $derived.by(() => {
    if (!account || draft.source === account.source) return '';
    const count = openPositions.length, positions = `${count} ${count === 1 ? 'position' : 'positions'}`;
    if (isSynced(account)) return `${count ? `Its ${positions} ${count === 1 ? 'becomes' : 'become'} yours to edit` : 'Its balance becomes yours to keep'}, from where ${SYNC_SOURCES[account.source].provider} left ${count === 1 ? 'it' : 'them'}.`;
    const provider = SYNC_SOURCES[draft.source as keyof typeof SYNC_SOURCES].provider;
    return `${count ? `Its ${positions} kept by hand ${count === 1 ? 'closes' : 'close'}; ` : ''}${provider} fills the account from its next sync.`;
  });

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (draft.source === 'ownit' && (!ownitConnected || email) && !requestId) { await sendLink(); return; }
    const next = { ...draft, address: draft.kind === 'evm' ? draft.address : null, totalObservedAt: draft.valuationMode === 'account_total' && draft.source === 'manual' ? checkedAt(checkedOn, initial.account?.totalObservedAt) : draft.totalObservedAt };
    if (next.kind === 'bitcoin' && !initial.account) {
      next.bitcoinXpub = bitcoinXpub.trim();
      next.bitcoinScanMode = next.bitcoinXpub.startsWith('xpub') ? bitcoinScanMode : undefined;
    }
    if (next.source === 'bitcoin') Object.assign(next, { valuationMode: 'detailed', totalValueUsd: null, totalObservedAt: initial.account?.source === 'bitcoin' ? initial.account.totalObservedAt : null });
    const issues = validateAccount(next, data.accounts);
    if (issues.length) { saveError(issues.map((issue) => issue.message).join(' ')); return; }
    const credentials = {
      binanceCredentials: next.source === 'binance' && (apiKey || apiSecret) ? { apiKey: apiKey.trim(), secret: apiSecret.trim() } : undefined,
      ownitCredentials: next.source === 'ownit' && requestId ? { requestId, link: link.trim() } : undefined
    };
    try { await onsave(next, credentials); }
    catch (cause) {
      if (credentials.ownitCredentials) requestId = link = '';
      saveError(cause instanceof Error ? cause.message : 'Try again.');
    }
  }
</script>

{#snippet choice(name: string, legend: string, options: ([string, string] | [string, string, boolean])[], value: string, onpick: (value: string) => void, disabled = false)}
  <fieldset class="segmented-field" {disabled}>
    <legend>{legend}</legend>
    <div class="segmented" role="radiogroup" aria-label={legend}>
      {#each options as [optionValue, label, unavailable]}<label><input type="radio" {name} value={optionValue} checked={value === optionValue} disabled={unavailable} onchange={() => onpick(optionValue)} /><span>{label}</span></label>{/each}
    </div>
  </fieldset>
{/snippet}

<form onsubmit={submit} oninvalidcapture={englishValidation} oninput={englishValidation} class="form-stack">
  {@render choice('account-kind', 'Account type', Object.entries(accountLabels), draft.kind, chooseKind, !!account || sending)}
  <label>Account name<input bind:value={draft.name} maxlength="120" required placeholder={namePlaceholders[draft.kind]} autocomplete="off" /></label>
  {#if matchingNames.length}
    <p class="notice warning" role="status">Possible duplicate: {matchingNames.map(item => `“${item.name}”${item.archived ? ' (archived)' : ''}`).join(', ')}. You can keep separate accounts with the same name.</p>
  {/if}
  {#if draft.kind === 'evm' || draft.kind === 'bitcoin'}
    {#if savedKey}
      <!-- An existing wallet keeps its address or key; the form shows it as it shows in the account's card. -->
      <div class="fixed-field">
        <span>{draft.kind === 'evm' ? 'Public EVM address' : 'Bitcoin account public key'}</span>
        <p><span class="monospace">{savedKey.full}</span><CopyButton value={savedKey.full} label={`Copy ${savedKey.label.toLowerCase()}`} notice={`${savedKey.label} copied.`} size={15} /></p>
        <small>{account?.bitcoinScanMode ? `${account.bitcoinScanMode === 'auto' ? 'Automatic address format' : bitcoinFormatLabels[account.bitcoinScanMode]}. ` : ''}{fixedKey(savedKey.label === 'Address' ? 'address' : 'public key')}</small>
      </div>
    {:else if draft.kind === 'evm'}
      <label>Public EVM address<input value={draft.address ?? ''} oninput={(event) => draft.address = event.currentTarget.value.trim()} required pattern={'0x[a-fA-F0-9]{40}'} placeholder="0x…" spellcheck="false" autocomplete="off" class="monospace" /><small>Read-only tracking. Never enter a seed phrase or private key.</small></label>
      {#if matchingAddress}<p class="form-error" role="status">{duplicateAddressMessage(matchingAddress)}</p>{/if}
    {:else}
      <label>Bitcoin account public key
        <input bind:value={bitcoinXpub} required placeholder="xpub, ypub or zpub" spellcheck="false" autocomplete="off" class="monospace" />
        <small>Use the mainnet account public key. Keep private keys and seed phrases in your wallet.</small>
        {#if bitcoinKeyInfo?.parsed?.format}
          <small aria-live="polite">Detected address format: {bitcoinFormatLabels[bitcoinKeyInfo.parsed.format]}{bitcoinKeyInfo.parsed.normalizedChecksum ? ' · Original xpub checksum verified' : ''}</small>
        {:else if bitcoinKeyInfo?.error}
          <small class="form-error" aria-live="polite">{bitcoinKeyInfo.error}</small>
        {/if}
      </label>
      {#if bitcoinKeyInfo?.parsed && !bitcoinKeyInfo.parsed.format}
        <label>Address format
          <select bind:value={bitcoinScanMode}>
            <option value="auto">Automatic</option>
            {#each BITCOIN_FORMATS as format}<option value={format}>{bitcoinFormatLabels[format]}</option>{/each}
          </select>
          <small>Automatic checks Legacy, Nested SegWit and Native SegWit.</small>
        </label>
      {/if}
    {/if}
  {/if}
  {#if sync}
    {@render choice('account-source', 'Balance source', [['manual', 'Manual'], [sync, `${SYNC_SOURCES[sync].provider} sync`, !syncOffered]], draft.source, chooseSource, sending)}
    {#if !syncOffered}
      <small class="source-note">{sync === 'binance'
        ? 'Binance sync connects on your own server, where you enter a read-only API key. The demo keeps exchanges manual.'
        : 'OwnIt sync is available on your own server.'}</small>
    {/if}
    {#if draft.source === 'binance' && !portfolio.demo}
      <label>Binance API key<input type="password" bind:value={apiKey} required={account?.source !== 'binance' || !!apiSecret} maxlength="256" autocomplete="new-password" /></label>
      <label>Binance API secret<input type="password" bind:value={apiSecret} required={account?.source !== 'binance' || !!apiKey} maxlength="256" autocomplete="new-password" /></label>
    {/if}
    {#if draft.source === 'ownit' && !portfolio.demo}
      <div class="ownit-signin">
        <label>OwnIt email
          <input type="email" bind:this={emailInput} bind:value={email} required={!ownitConnected} readonly={!!requestId || sending}
            placeholder="you@example.com" maxlength="254" autocomplete="email" spellcheck="false" />
        </label>
        {#if requestId}
          <label>Magic link
            <input type="password" required bind:value={link} placeholder="Paste the link from your email" autocomplete="off" spellcheck="false" maxlength="4096" />
            <small role="status">Email sent. Copy the sign-in link without opening it, then paste it here.</small>
          </label>
          <button class="button secondary" type="button" disabled={busy} onclick={() => requestId = link = ''}>Change email or resend</button>
        {:else}
          <button class="button secondary" type="button" disabled={sending || busy || offline || !email.trim()} onclick={sendLink}>{sending ? 'Sending…' : 'Send magic link'}</button>
          <small>{ownitConnected ? 'Use the same OwnIt account to reconnect. Leave blank to keep the current connection.' : 'Your server stores an encrypted OwnIt session. Reconnect here when it expires.'}</small>
        {/if}
      </div>
    {/if}
    {#if draft.source !== 'manual'}
      <small class="source-note" class:form-error={noDeBankSlot}>{noDeBankSlot ? 'All DeBank sync slots on this server are in use. Add this wallet as Manual, or switch another wallet to Manual first.'
        : `${SYNC_SOURCES[sync].reads}${draft.source === 'binance' ? ` ${account?.source === 'binance' ? 'Enter both fields to replace the key. ' : ''}Use a read-only HMAC key with trading and transfer permissions disabled.` : ''}`}</small>
    {:else if wallet}
      {@render choice('account-valuation', 'Valuation method', [['detailed', 'Sum of positions'], ['account_total', 'One net value']], draft.valuationMode, (value) => draft.valuationMode = value as Account['valuationMode'])}
      {#if draft.valuationMode === 'account_total'}
        <div class="form-grid">
          <label>Net value (USD)<DecimalInput bind:value={draft.totalValueUsd} required allowNegative /></label>
          <label>Checked on<input type="date" bind:value={checkedOn} max={localDay()} required /></label>
        </div>
      {/if}
    {/if}
  {/if}
  <JurisdictionField bind:value={draft.jurisdiction} fallback={defaultJurisdiction(draft)} from="default" />
  <WebsiteIconField bind:value={draft.websiteUrl} label={draft.name} logo={draft.kind === 'bitcoin' ? tokenIcons.bitcoin : null} fallback={draft.kind === 'evm' ? walletIcon(draft.address) : null} />
  {#if changingMode}
    <div class="notice warning"><strong>{sourceChange ? 'Confirm balance source change' : 'Confirm valuation change'}</strong>{#if sourceChange}<p>{sourceChange}</p>{/if}<p>Portfolio before: {estimateMoney(current.valueUsd, current)}<br />Portfolio after: {estimateMoney(proposed?.valueUsd ?? null, proposed ?? undefined)}</p><label class="check-label"><input type="checkbox" bind:checked={confirmed} />I understand that this changes which values are included.</label></div>
  {/if}
  {#if offline}<p class="notice warning" role="status">You’re offline. Reconnect before saving.</p>{/if}
  <div class="form-actions"><button type="button" class="button secondary" onclick={oncancel}>Cancel</button><button class="button primary" disabled={busy || sending || (draft.source === 'ownit' && (!ownitConnected || !!email) && !(requestId && link.trim())) || offline || !!matchingAddress || noDeBankSlot || (changingMode && !confirmed)}>{busy ? 'Saving…' : account ? 'Save account' : 'Add account'}</button></div>
</form>

<style>
  .ownit-signin { display: grid; gap: 12px; padding: 16px; background: var(--surface-subtle); border: 1px solid var(--control-line); border-radius: var(--radius); }
  .ownit-signin .button { justify-self: start; }
  .ownit-signin small { color: var(--muted); font-size: 12px; line-height: 1.45; }
  /* Laid out like the form's labelled fields, with the value shown rather than editable. */
  .fixed-field { display: grid; gap: 7px; }
  .fixed-field > span { color: var(--label); font-size: 13px; font-weight: 550; }
  .fixed-field p { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; margin: 0; padding: 10px 8px 10px 12px; border: 1px solid var(--control-line); border-radius: var(--radius); background: var(--surface-subtle); font-size: 12px; }
  .fixed-field p > span { min-width: 0; overflow-wrap: anywhere; }
  .fixed-field small, .source-note { color: var(--muted); font-size: 12px; }
</style>
