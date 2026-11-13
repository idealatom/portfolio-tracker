<script lang="ts">
  import { onMount } from 'svelte';
  import type { PortfolioSettings } from '#lib/domain/types.ts';
  import { portfolio } from '#lib/client/portfolio.svelte.ts';
  import { dateTime } from './display';
  import SearchSelect from './SearchSelect.svelte';
  import ThemeSwitch from './ThemeSwitch.svelte';
  let timezone = $state(portfolio.data?.settings.timezone ?? 'UTC');
  let timeFormat = $state<NonNullable<PortfolioSettings['timeFormat']>>(portfolio.data?.settings.timeFormat ?? '24h');
  const browserTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  let importTimezone = $state('');
  let importFile = $state<File | null>(null);
  let selectedRows = $state<string[]>([]);
  let confirmed = $state(false);
  let copied = $state(false);
  let error = $state('');
  const timezoneOptions = [...new Set(['UTC', portfolio.data?.settings.timezone ?? 'UTC', browserTimezone, ...Intl.supportedValuesOf('timeZone')])].map((zone) => {
    const offset = new Intl.DateTimeFormat('en', { timeZone: zone, timeZoneName: 'longOffset' }).formatToParts(new Date()).find(part => part.type === 'timeZoneName')!.value.replace('GMT', 'UTC');
    return { value: zone, label: `${zone.replaceAll('_', ' ')} (${offset === 'UTC' ? 'UTC+00:00' : offset})` };
  });
  let preview = $derived(portfolio.importPreview);
  let previewCounts = $derived(preview?.counts ?? (preview?.data ? { accounts: preview.data.accounts.length, positions: preview.data.positions.length, snapshots: preview.data.snapshots.length } : null));
  let browserUsage = $derived(portfolio.operatorStatus?.browser as Record<string, number | string> | undefined);
  let quotes = $derived(portfolio.data?.quotes ?? []);
  let quoteProviders = $derived(new Set(quotes.filter(quote => quote.kind !== 'fx').map(quote => portfolio.data?.instruments.find(instrument => instrument.id === quote.instrumentId)?.provider)));
  let stockQuotes = $derived(quoteProviders.has('yahoo'));
  let cryptoQuotes = $derived(quoteProviders.has('defillama'));
  let sources = $derived([
    { name: 'Exchange rates', ready: quotes.some((quote) => quote.kind === 'fx'), status: quotes.some((quote) => quote.kind === 'fx') ? 'Available' : 'Awaiting first refresh', note: 'Shared USD rates. A balance without a rate stays unvalued.' },
    { name: 'Stock prices', ready: stockQuotes, status: stockQuotes ? 'Hourly quotes' : 'Manual prices', note: 'Tickers you hold refresh hourly from Yahoo Finance. Quantities never change automatically.' },
    { name: 'Crypto prices', ready: cryptoQuotes, status: cryptoQuotes ? 'Hourly quotes' : 'Not used', note: 'Wallet tokens are priced hourly by DefiLlama. A token without a market price keeps the DeBank value from its last sync.' },
    { name: 'DeBank wallets', ready: !!portfolio.data?.accounts.some((account) => account.source === 'debank'), status: portfolio.data?.accounts.some((account) => account.source === 'debank') ? 'Daily sync' : 'Not used', note: 'Public addresses, read-only. A failed or stale sync keeps the previous balance.' }
  ]);
  onMount(() => { void portfolio.loadOperatorStatus(); });

  async function run(action: () => Promise<unknown>, success = '') {
    error = ''; portfolio.notice = '';
    try {
      const result = await action();
      if (result === false) throw new Error(portfolio.error || 'The action could not be completed.');
      if (success) portfolio.notice = success;
    } catch (cause) { error = cause instanceof Error ? cause.message : 'The action could not be completed.'; }
  }

  async function previewImport() {
    confirmed = false; selectedRows = [];
    if (!importFile) return;
    await run(() => portfolio.previewImport(importFile!, importTimezone || undefined));
    selectedRows = (portfolio.importPreview?.positions ?? []).filter((position: { id: string }) => !portfolio.importPreview?.duplicates?.includes(position.id)).map((position: { id: string }) => position.id);
  }
</script>

<div class="settings-layout">
  <section class="settings-panel">
    <div class="section-heading">
      <div><h2>Preferences</h2><p class="muted">Signed in as {portfolio.profile?.email ?? 'personal account'}</p></div>
      <button class="button secondary small" onclick={() => run(() => portfolio.signOut())}>Sign out</button>
    </div>
    <form class="settings-inline-form" onsubmit={(event) => { event.preventDefault(); run(() => portfolio.saveSettings({ timezone, timeFormat }), 'Preferences saved.'); }}>
      <SearchSelect label="Timezone" bind:value={timezone} options={timezoneOptions} resetValue="UTC" required />
      <button type="button" class="button secondary" onclick={() => timezone = browserTimezone}>Use browser timezone</button>
      <fieldset class="segmented-field">
        <legend>Time format</legend>
        <div class="segmented" role="radiogroup" aria-label="Time format">
          {#each [['24h', '24-hour · 23:59'], ['12h', '12-hour · 11:59 PM']] as [value, label]}<label><input type="radio" name="time-format" {value} bind:group={timeFormat} /><span>{label}</span></label>{/each}
        </div>
      </fieldset>
      <button class="button primary" disabled={portfolio.busy || !portfolio.online}>Save preferences</button>
    </form>
    <div class="theme-setting"><ThemeSwitch variant="settings" /><p class="muted">Applies right away and is remembered on this device.</p></div>
  </section>

  <section class="settings-panel">
    <div class="section-heading"><div><h2>Backup & import</h2><p class="muted">Last full backup: {dateTime(portfolio.lastExportAt, portfolio.data?.settings)}</p></div></div>
    <div class="export-actions">
      <div><strong>Full backup</strong><p class="muted">JSON with accounts, positions, observations and history.</p><button class="button secondary" disabled={portfolio.busy} onclick={() => run(() => portfolio.exportJson(), 'Backup downloaded. Store it somewhere private and durable.')}>Download JSON</button></div>
      <div><strong>Current positions</strong><p class="muted">CSV for spreadsheets, also usable as an import template.</p><button class="button secondary" disabled={portfolio.busy} onclick={() => run(() => portfolio.exportCsv(), 'CSV downloaded.')}>Download CSV</button></div>
    </div>
    <div class="import-block">
      <h3>Import</h3>
      <p class="muted">CSV adds the rows you select. JSON restores a full backup into an empty portfolio. Nothing changes until you confirm.</p>
      <label>JSON backup or CSV positions<input type="file" accept=".json,.csv,application/json,text/csv" onchange={(event) => { importFile = event.currentTarget.files?.[0] ?? null; confirmed = false; portfolio.importPreview = null; }} /></label>
      {#if importFile?.name.toLowerCase().endsWith('.csv')}<SearchSelect label="Timezone for dates without an offset" bind:value={importTimezone} options={[{ value: '', label: 'Use only dates with explicit offsets' }, ...timezoneOptions]} />{/if}
      <button class="button secondary" disabled={!importFile || portfolio.busy} onclick={previewImport}>Preview import</button>
      {#if preview}
        <div class="import-preview">
          <h3>Import preview</h3>
          {#if previewCounts}<div class="preview-counts">{#each Object.entries(previewCounts) as [key, value]}<span><strong>{value}</strong> {key}</span>{/each}</div>{/if}
          {#each preview.warnings ?? [] as warning}<p class="notice warning">{typeof warning === 'string' ? warning : warning.message}</p>{/each}
          {#each preview.errors ?? preview.issues ?? [] as issue}<p class="form-error">{issue.row ? `Row ${issue.row}: ` : issue.path ? `${issue.path}: ` : ''}{issue.message ?? issue}</p>{/each}
          {#if preview.positions}
            <div class="table-scroll"><table><thead><tr><th>Select</th><th>Asset</th><th>Currency</th><th>Quantity / value</th><th>Review</th></tr></thead><tbody>
              {#each preview.positions as position}<tr><td><label class="check-label"><input type="checkbox" aria-label={`Import ${position.name}`} value={position.id} bind:group={selectedRows} /><span class="sr-only">Import {position.name}</span></label></td><td>{position.name}</td><td>{position.currency}</td><td>{position.quantity ?? position.manualTotalValue}</td><td>{preview.duplicates?.includes(position.id) ? 'Potential duplicate' : 'New position'}</td></tr>{/each}
            </tbody></table></div>
            <p class="muted">{selectedRows.length} rows selected. Existing positions stay unchanged.</p>
          {/if}
          {#if preview.canConfirm}
            <label class="check-label"><input type="checkbox" bind:checked={confirmed} />I reviewed this preview and confirm importing this data into my portfolio.</label>
            <button class="button primary" disabled={!confirmed || portfolio.busy || (preview.format === 'csv' && !selectedRows.length)} onclick={() => run(() => portfolio.confirmImport(selectedRows), 'Import completed.')}>Confirm import</button>
          {:else}<p class="notice">Import cannot proceed. Correct the reported issues. Replacing a nonempty portfolio requires a verified durable backup and remains blocked until that protection is available.</p>{/if}
        </div>
      {/if}
    </div>
  </section>

  <section class="settings-panel">
    <div class="section-heading"><div><h2>Data sources</h2><p class="muted">Prices refresh automatically; balances change only when you or a sync confirm them.</p></div><button class="button secondary small" disabled={portfolio.busy || !portfolio.online} onclick={() => run(() => portfolio.refresh())}>Refresh prices</button></div>
    <div class="source-list">{#each sources as source}<div><strong>{source.name}</strong><span class="status-badge" class:missing={!source.ready}>{source.status}</span><p>{source.note}</p></div>{/each}</div>
    {#if portfolio.refreshRuns.length}
      <details class="refresh-log"><summary>Recent background activity</summary>{#each portfolio.refreshRuns as refreshRun}<div class="refresh-entry"><strong>{refreshRun.status.replaceAll('_', ' ')}</strong><span>{dateTime(refreshRun.finishedAt, portfolio.data?.settings)}</span>{#if refreshRun.error}<p class="form-error">{refreshRun.error}</p>{/if}</div>{/each}</details>
    {/if}
  </section>

  {#if portfolio.profile?.operator}
    <section class="settings-panel">
      <div class="section-heading"><div><h2>Operator</h2><p class="muted">Free-tier usage across the project and private invitations.</p></div><button class="button secondary small" onclick={() => run(() => portfolio.loadOperatorStatus())}>Update usage</button></div>
      {#if portfolio.operatorStatus}
        <dl class="detail-grid">
          <div><dt>Active users</dt><dd>{portfolio.operatorStatus.activeUsers} of {portfolio.operatorStatus.maxUsers}{portfolio.operatorStatus.registrationsPaused ? ' · registrations paused' : ''}</dd></div>
          <div><dt>Database usage</dt><dd>{Number(portfolio.operatorStatus.databaseUsagePercent).toFixed(1)}% · {(Number(portfolio.operatorStatus.databaseBytes) / 1000000).toFixed(1)} MB</dd></div>
          {#if browserUsage}<div><dt>Browser budget today (UTC)</dt><dd>{browserUsage.chargedSeconds} / {browserUsage.dailyLimitSeconds} s · {browserUsage.manualSeconds} s manual</dd></div>{/if}
        </dl>
        {#if Number(portfolio.operatorStatus.databaseUsagePercent) >= 70}<p class="notice warning">Database usage has reached {Number(portfolio.operatorStatus.databaseUsagePercent) >= 85 ? 'the 85% threshold' : 'the 70% warning threshold'}. Export and preserve data before changing retention or storage.</p>{/if}
      {:else}<p class="muted">{portfolio.demo ? 'Measured cloud usage is unavailable in the local demo.' : 'Loading measured project usage…'}</p>{/if}
      <div class="import-block">
        <h3>Invite someone</h3>
        <p class="muted">Gives a separate, private portfolio. One use, valid for seven days. Limits: 10 users, 10 EVM addresses and 200 manual positions per user.</p>
        <button class="button secondary" disabled={portfolio.busy || portfolio.demo} onclick={() => run(() => portfolio.mutate('create_invitation'))}>Create invitation</button>
        {#if portfolio.invitationUrl}<label>Private invitation link<input readonly value={portfolio.invitationUrl} /></label><button class="button secondary" onclick={() => run(async () => { await navigator.clipboard.writeText(portfolio.invitationUrl!); copied = true; })}>{copied ? 'Copied' : 'Copy invitation'}</button>{/if}
        {#if portfolio.demo}<p class="muted">Invitations are available after the cloud project is connected.</p>{/if}
      </div>
    </section>
  {/if}

  <p class="muted settings-privacy">Your portfolio is isolated from other members. The operator can administer the database; this is not end-to-end encryption. Closing a position or archiving an account keeps its history. To delete your account, export your data and contact the operator.</p>
  {#if error}<p class="form-error" role="alert">{error}</p>{/if}
</div>

<style>
  .settings-inline-form :global(.segmented-field) { flex: 0 0 auto; }
  .theme-setting { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 8px 16px; padding-top: 18px; border-top: 1px solid var(--line); }
  .theme-setting > p { font-size: 12px; padding-bottom: 8px; }
  @media (max-width: 680px) { .theme-setting > :global(.segmented-field) { flex: 1 1 100%; } }
  .settings-privacy { font-size: 12px; max-width: 760px; }
  .refresh-log :global(.refresh-entry) { margin-top: 6px; border-radius: 6px; }
</style>
