<script lang="ts">
  import { hint } from './hint';
  import { onMount } from 'svelte';
  import { canSyncWallet } from '#lib/domain/accounts.ts';
  import { CURRENCY_FORMATS, DEFAULT_NUMBER_STYLE, formatMoney, formatQuantity, NUMBER_FORMATS } from '#lib/domain/decimal.ts';
  import type { PortfolioSettings } from '#lib/domain/types.ts';
  import { portfolio } from '#lib/client/portfolio.svelte.ts';
  import { toasts } from '#lib/client/toasts.svelte.ts';
  import { dateTime, formatDigits } from './display';
  import ActionIcon from './ActionIcon.svelte';
  import SearchSelect from './SearchSelect.svelte';
  import ThemeSwitch from './ThemeSwitch.svelte';
  import AgentAccess from './AgentAccess.svelte';
  type TimeFormat = NonNullable<PortfolioSettings['timeFormat']>;
  type Preferences = Required<Pick<PortfolioSettings, 'timezone' | 'timeFormat' | 'numberFormat' | 'currencyFormat'>>;
  /** The stored preferences, with the default of each one never chosen. */
  const storedPreferences = (settings: PortfolioSettings | undefined): Preferences => ({
    timezone: settings?.timezone ?? 'UTC', timeFormat: settings?.timeFormat ?? '24h',
    numberFormat: settings?.numberFormat ?? DEFAULT_NUMBER_STYLE.numberFormat, currencyFormat: settings?.currencyFormat ?? DEFAULT_NUMBER_STYLE.currencyFormat
  });
  let preferences = $state(storedPreferences(portfolio.data?.settings));
  const timeFormats: [TimeFormat, string][] = [['24h', '24-hour · 23:59'], ['12h', '12-hour · 11:59 PM']];
  let savingPreferences = $state(false);
  let queuedPreferences: Preferences | null = null;
  const browserTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  let importTimezone = $state('');
  let importFile = $state<File | null>(null);
  let selectedRows = $state<string[]>([]);
  let confirmed = $state(false);
  const timezoneOptions = [...new Set(['UTC', portfolio.data?.settings.timezone ?? 'UTC', browserTimezone, ...Intl.supportedValuesOf('timeZone')])].map((zone) => {
    const offset = new Intl.DateTimeFormat('en', { timeZone: zone, timeZoneName: 'longOffset' }).formatToParts(new Date()).find(part => part.type === 'timeZoneName')!.value.replace('GMT', 'UTC');
    return { value: zone, label: `${zone.replaceAll('_', ' ')} (${offset === 'UTC' ? 'UTC+00:00' : offset})` };
  });
  let preview = $derived(portfolio.importPreview);
  let browserUsage = $derived(portfolio.systemStatus?.browser as Record<string, number | string> | undefined);
  let renderer = $derived(portfolio.systemStatus?.renderer as { name: 'chrome' | 'cloudflare'; dailyLimitSeconds: number | null } | null | undefined);
  let quotes = $derived(portfolio.data?.quotes ?? []);
  let quoteProviders = $derived(new Set(quotes.filter(quote => quote.kind !== 'fx').map(quote => portfolio.data?.instruments.find(instrument => instrument.id === quote.instrumentId)?.provider)));
  let stockSources = $derived([quoteProviders.has('yahoo') && 'Yahoo Finance', quoteProviders.has('ownit') && 'OwnIt'].filter(Boolean).join(' · '));
  let cryptoQuotes = $derived(quoteProviders.has('defillama'));
  let debankWallets = $derived(portfolio.data?.accounts.filter(account => account.source === 'debank' && !account.archived) ?? []);
  let syncEnabled = $derived(debankWallets.filter(canSyncWallet).length);
  let syncManual = $derived(portfolio.data?.accounts.filter(account => account.kind === 'evm' && account.source === 'manual' && !account.archived).length ?? 0);
  let walletSyncStatus = $derived([syncEnabled ? `${syncEnabled} syncing` : '', syncManual ? `${syncManual} kept by hand` : ''].filter(Boolean).join(' · ') || 'Not used');
  let sources = $derived([
    { name: 'Exchange rates', ready: quotes.some((quote) => quote.kind === 'fx'), status: quotes.some((quote) => quote.kind === 'fx') ? 'Available' : 'Awaiting first refresh' },
    { name: 'Stock prices', ready: !!stockSources, status: stockSources ? `Hourly · ${stockSources}` : 'Manual prices' },
    { name: 'Crypto prices', ready: cryptoQuotes, status: cryptoQuotes ? 'Hourly · DefiLlama' : 'Not used' },
    { name: 'DeBank wallets', ready: syncEnabled > 0, status: walletSyncStatus }
  ]);
  onMount(() => { void portfolio.loadSystemStatus(); return () => portfolio.resetImport(); });
  // Between saves the controls show the stored preferences, so a failed save reverts and changes from other devices appear.
  $effect(() => {
    const settings = portfolio.data?.settings;
    if (!settings || savingPreferences) return;
    preferences = storedPreferences(settings);
  });

  /** Preferences save as soon as they change. A change made during a save is sent after it, and the last one wins. */
  async function savePreferences() {
    queuedPreferences = { ...preferences };
    if (savingPreferences) return;
    savingPreferences = true;
    try {
      while (queuedPreferences) {
        // Wait for another operation, such as a price refresh, instead of failing the save.
        while (portfolio.busy) await new Promise((resolve) => setTimeout(resolve, 100));
        const next = queuedPreferences;
        queuedPreferences = null;
        const stored = storedPreferences(portfolio.data?.settings);
        if ((Object.keys(next) as (keyof Preferences)[]).every(key => stored[key] === next[key])) continue;
        if (!await run(() => portfolio.saveSettings(next))) queuedPreferences = null;
      }
    } finally { savingPreferences = false; }
  }

  async function run(action: () => Promise<unknown>, success = '') {
    try {
      const result = await action();
      if (result === false) throw new Error(portfolio.error || 'The action could not be completed.');
      if (success) toasts.success(success);
      return true;
    } catch (cause) {
      toasts.error(cause instanceof Error ? cause.message : 'The action could not be completed.', { title: 'Something needs attention' });
      return false;
    }
  }

  async function previewImport() {
    confirmed = false; selectedRows = [];
    if (!importFile) return;
    await run(() => portfolio.previewImport(importFile!, importTimezone || undefined));
    const result = portfolio.importPreview;
    if (result?.format === 'csv') selectedRows = result.positions.filter(position => !result.duplicates.includes(position.id) && !result.scaleWarnings[position.id]).map(position => position.id);
  }
</script>

<div class="settings-layout">
  <section class="settings-panel">
    <div class="section-heading">
      <div><h2>Preferences</h2><p class="muted">{portfolio.demo ? 'Demo mode' : 'This browser is signed in'}</p></div>
      {#if !portfolio.demo}<div class="inline-actions">
        <button class="button secondary small" onclick={() => run(() => portfolio.signOut())}><ActionIcon name="signOut" />Sign out</button>
        <button class="button secondary small" {@attach hint('Ends the session in every browser and device')} onclick={() => run(() => portfolio.signOut(true))}>Sign out everywhere</button>
      </div>{/if}
    </div>
    <div class="settings-inline-form">
      <SearchSelect label="Timezone" bind:value={preferences.timezone} options={timezoneOptions} disabled={!portfolio.online} onchange={() => void savePreferences()} required />
      <button type="button" class="button secondary" disabled={!portfolio.online} onclick={() => { preferences.timezone = browserTimezone; void savePreferences(); }}>Use browser timezone</button>
    </div>
    <div class="display-preferences">
      <fieldset class="segmented-field" disabled={!portfolio.online}>
        <legend>Time format</legend>
        <div class="segmented" role="radiogroup" aria-label="Time format">
          {#each timeFormats as [value, label] (value)}<label><input type="radio" name="time-format" {value} checked={preferences.timeFormat === value} onchange={() => { preferences.timeFormat = value; void savePreferences(); }} /><span>{label}</span></label>{/each}
        </div>
      </fieldset>
      <fieldset class="segmented-field" disabled={!portfolio.online}>
        <legend>Number format</legend>
        <div class="segmented" role="radiogroup" aria-label="Number format">
          {#each NUMBER_FORMATS as value (value)}<label><input type="radio" name="number-format" {value} checked={preferences.numberFormat === value} onchange={() => { preferences.numberFormat = value; void savePreferences(); }} /><span>{formatQuantity('1234.56', { ...preferences, numberFormat: value })}</span></label>{/each}
        </div>
      </fieldset>
      <fieldset class="segmented-field" disabled={!portfolio.online}>
        <legend>Currency format</legend>
        <div class="segmented" role="radiogroup" aria-label="Currency format">
          {#each CURRENCY_FORMATS as value (value)}<label><input type="radio" name="currency-format" {value} checked={preferences.currencyFormat === value} onchange={() => { preferences.currencyFormat = value; void savePreferences(); }} /><span>{formatMoney('1234', 'USD', 0, { ...preferences, currencyFormat: value })}</span></label>{/each}
        </div>
      </fieldset>
      <ThemeSwitch variant="settings" />
    </div>
  </section>

  <section class="settings-panel">
    <div class="section-heading"><div><h2>Backup & import</h2><p class="muted">Last full backup: {dateTime(portfolio.lastExportAt, portfolio.data?.settings)}</p></div></div>
    <div class="export-actions">
      <div><strong>Full backup</strong><button class="button secondary" disabled={portfolio.busy} onclick={() => run(() => portfolio.exportJson())}><ActionIcon name="download" />Download JSON</button></div>
      <div><strong>Current positions</strong><button class="button secondary" disabled={portfolio.busy} onclick={() => run(() => portfolio.exportCsv())}><ActionIcon name="download" />Download CSV</button></div>
    </div>
    <div class="import-block">
      <h3>Import</h3>
      <label>JSON backup or CSV positions<input type="file" accept=".json,.csv,application/json,text/csv" onchange={(event) => { importFile = event.currentTarget.files?.[0] ?? null; portfolio.resetImport(); }} /></label>
      {#if importFile?.name.toLowerCase().endsWith('.csv')}<SearchSelect label="Timezone for dates without an offset" bind:value={importTimezone} onchange={() => portfolio.resetImport()} options={[{ value: '', label: 'Use only dates with explicit offsets' }, ...timezoneOptions]} />{/if}
      <button class="button secondary" disabled={!importFile || portfolio.busy} onclick={previewImport}>Preview import</button>
      {#if preview}
        <div class="import-preview">
          <h3>Import preview</h3>
          {#if preview.format === 'json'}<div class="preview-counts">{#each Object.entries(preview.counts) as [key, value]}<span><strong>{value}</strong> {key}</span>{/each}</div>{/if}
          {#if preview.warning}<p class="notice warning">{preview.warning}</p>{/if}
          {#each preview.issues as issue}<p class="form-error">{issue.path ? `${issue.path}: ` : ''}{issue.message}</p>{/each}
          {#if preview.format === 'csv'}
            {#each Object.values(preview.scaleWarnings) as warning}<p class="notice warning">{warning}</p>{/each}
            <div class="table-scroll"><table><thead><tr><th>Select</th><th>Asset</th><th>Currency</th><th>Quantity / value</th><th>Review</th></tr></thead><tbody>
              {#each preview.positions as position}<tr><td><label class="check-label"><input type="checkbox" aria-label={`Import ${position.name}`} value={position.id} bind:group={selectedRows} /><span class="sr-only">Import {position.name}</span></label></td><td>{position.name}</td><td>{position.currency}</td><td>{position.quantity ?? position.manualTotalValue}</td><td>{preview.duplicates.includes(position.id) ? 'Potential duplicate' : preview.scaleWarnings[position.id] ? 'Check price scale' : 'New position'}</td></tr>{/each}
            </tbody></table></div>
            <p class="muted">{selectedRows.length} rows selected. Existing positions stay unchanged.</p>
          {/if}
          {#if preview.canConfirm}
            <label class="check-label"><input type="checkbox" bind:checked={confirmed} />I reviewed this preview and confirm importing this data into my portfolio.</label>
            <button class="button primary" disabled={!confirmed || portfolio.busy || (preview.format === 'csv' && !selectedRows.length)} onclick={() => run(() => portfolio.confirmImport(selectedRows))}>Confirm import</button>
          {:else}<p class="notice">Import cannot proceed.</p>{/if}
        </div>
      {/if}
    </div>
  </section>

  <AgentAccess />

  <section class="settings-panel">
    <div class="section-heading"><h2>Data sources</h2><button class="button secondary small" disabled={portfolio.busy || !portfolio.online} onclick={() => run(() => portfolio.refresh())}><ActionIcon name="sync" />Refresh prices</button></div>
    <div class="source-list">{#each sources as source}<div><strong>{source.name}</strong><span class="status-badge" class:missing={!source.ready}>{source.status}</span></div>{/each}</div>
    {#if portfolio.lastRefresh}
      {@const refreshRun = portfolio.lastRefresh}
      <details class="refresh-log"><summary>Recent background activity</summary><div class="refresh-entry"><strong>{refreshRun.status.replaceAll('_', ' ')}</strong><span>{dateTime(refreshRun.finishedAt, portfolio.data?.settings)}</span>{#if refreshRun.error}<p class="form-error">{refreshRun.error}</p>{/if}</div></details>
    {/if}
  </section>

  {#if portfolio.systemStatus}
    <section class="settings-panel">
      <div class="section-heading"><h2>Server</h2><button class="button secondary small" onclick={async () => { if (await portfolio.loadSystemStatus()) toasts.success('Usage updated.'); }}>Update usage</button></div>
      <dl class="detail-grid">
        <div><dt>Database size</dt><dd>{formatDigits((Number(portfolio.systemStatus.databaseBytes) / 1000000).toFixed(1))} MB</dd></div>
        <div><dt>Browser for DeBank</dt><dd>{renderer ? renderer.name === 'chrome' ? 'This server\'s own Chrome' : 'Cloudflare Browser Rendering' : 'Not set up · wallets are confirmed by hand'}</dd></div>
        {#if browserUsage && renderer}<div><dt>Browser time today (UTC)</dt><dd>{browserUsage.chargedSeconds}{renderer.dailyLimitSeconds === null ? '' : ` / ${renderer.dailyLimitSeconds}`} s · {browserUsage.syncs} {browserUsage.syncs === 1 ? 'sync' : 'syncs'}</dd></div>{/if}
      </dl>
    </section>
  {/if}

</div>

<style>
  .display-preferences { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 16px 28px; }
  @media (max-width: 680px) { .display-preferences > :global(.segmented-field) { flex: 1 1 100%; } }
  .refresh-log :global(.refresh-entry) { margin-top: 6px; border-radius: 6px; }
</style>
