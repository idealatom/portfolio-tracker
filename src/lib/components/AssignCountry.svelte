<script lang="ts">
  import { portfolio } from '#lib/client/portfolio.svelte.ts';
  import { toasts } from '#lib/client/toasts.svelte.ts';
  import type { PortfolioData } from '#lib/domain/types.ts';
  import { jurisdictionOptions, countryName, unspecifiedJurisdictions } from '#lib/domain/countries.ts';
  import Modal from './Modal.svelte';
  import SearchSelect from './SearchSelect.svelte';
  import { accountLabels, positionName } from './display';

  let { data, onclose }: { data: PortfolioData; onclose: () => void } = $props();
  type AssignmentTarget = 'accounts' | 'assets';
  let mode = $state<AssignmentTarget>('accounts');
  let pendingMode = $state<AssignmentTarget | null>(null);
  let country = $state('');
  let query = $state('');
  let selected = $state<string[]>([]);
  let error = $state('');
  let eligible = $derived(unspecifiedJurisdictions(data, portfolio.profile?.id ?? ''));
  let accounts = $derived(new Map(data.accounts.map(a => [a.id, a])));
  let rows = $derived.by(() => {
    const instruments = new Map(data.instruments.map(i => [i.id, i]));
    const choices = mode === 'accounts'
      ? eligible.accounts.map(a => ({ id: a.id, label: a.name, detail: accountLabels[a.kind] }))
      : eligible.assets
          .map(p => ({ id: p.id, label: positionName(p, p.privateInstrument ?? instruments.get(p.instrumentId ?? '')), detail: accounts.get(p.accountId)!.name }));
    return choices.sort((a, b) => a.label.localeCompare(b.label) || a.detail.localeCompare(b.detail));
  });
  let visible = $derived(rows.filter(row => (row.label + ' ' + row.detail).toLowerCase().includes(query.trim().toLowerCase())));
  let allChecked = $derived(visible.length > 0 && visible.every(row => selected.includes(row.id)));
  function changeMode(next: AssignmentTarget) {
    pendingMode = null;
    mode = next;
    selected = [];
    query = '';
    error = '';
  }
  function switchMode(next: AssignmentTarget) {
    if (mode === next || portfolio.busy) return;
    if (selected.length) pendingMode = next;
    else changeMode(next);
  }
  function toggleVisible() {
    const ids = new Set(visible.map(row => row.id));
    selected = allChecked ? selected.filter(id => !ids.has(id)) : [...new Set([...selected, ...ids])];
  }
  async function save() {
    error = '';
    if (!await portfolio.mutate('assign_country', { target: mode, ids: [...selected], countryCode: country })) {
      error = portfolio.error || 'Could not save the country.';
      return;
    }
    toasts.success(`Assigned ${countryName(country)} to ${selected.length} ${mode === 'accounts' ? (selected.length === 1 ? 'account' : 'accounts') : (selected.length === 1 ? 'asset' : 'assets')}.`);
    onclose();
  }
</script>

<Modal title="Assign country" dirty={!!country || selected.length > 0} {onclose}>
  {#snippet children(close)}
    <div class="assignment">
      <div class="mode" role="group" aria-label="Assign country to">
        <button type="button" aria-pressed={mode === 'accounts'} onclick={() => switchMode('accounts')}>Accounts</button>
        <button type="button" aria-pressed={mode === 'assets'} onclick={() => switchMode('assets')}>Assets</button>
      </div>
      <p class="muted">{mode === 'accounts' ? 'Assets inherit their account’s country unless they have their own.' : 'Set the country for selected assets across accounts.'}</p>
      <input type="search" bind:value={query} aria-label={`Search ${mode}`} placeholder={`Search ${mode}…`} />
      <label class="choice select-all"><input type="checkbox" checked={allChecked} disabled={!visible.length} onchange={toggleVisible} />Select all shown ({visible.length})</label>
      <div class="choices" role="group" aria-label={`Unspecified ${mode}`}>
        {#each visible as row (row.id)}
          <label class="choice"><input type="checkbox" value={row.id} bind:group={selected} /><span>{row.label}<small>{row.detail}</small></span></label>
        {:else}
          <p class="muted">{query ? 'No matches.' : `No unspecified ${mode}.`}</p>
        {/each}
      </div>
      <SearchSelect label="Country / jurisdiction" bind:value={country} options={jurisdictionOptions} placeholder="Choose a country…" />
      {#if error}<p class="error" role="alert">{error}</p>{/if}
      <div class="form-actions"><button class="button secondary" onclick={close}>Cancel</button><button class="button primary" disabled={!country || !selected.length || portfolio.busy || !portfolio.online} onclick={save}>Assign country{selected.length ? ` (${selected.length})` : ''}</button></div>
    </div>
  {/snippet}
</Modal>

{#if pendingMode}
  {@const nextMode = pendingMode}
  <Modal title="Discard selection?" onclose={() => pendingMode = null}>
    {#snippet children(keep)}
      <p>Switching to {nextMode} clears your current selection.</p>
      <div class="form-actions">
        <button type="button" class="button secondary" onclick={keep}>Keep selection</button>
        <button type="button" class="button danger" onclick={() => changeMode(nextMode)}>Discard and switch</button>
      </div>
    {/snippet}
  </Modal>
{/if}

<style>
  .assignment { display: grid; gap: 12px; }
  .assignment p, .form-actions { margin: 0; }
  .mode { display: flex; gap: 4px; }
  .mode button { padding: 7px 14px; border: 1px solid var(--line); border-radius: 5px; }
  .mode button[aria-pressed=true] { color: var(--accent-dark); border-color: var(--accent); font-weight: 600; }
  .choice span { min-width: 0; overflow-wrap: anywhere; }
  .choices { overflow-y: auto; max-height: min(28vh, 240px); border-block: 1px solid var(--line); }
  .assignment .choice { display: flex; flex-direction: row; justify-content: flex-start; align-items: center; gap: 10px; padding: 7px 2px; cursor: pointer; }
  .choice input { width: 16px; height: 16px; flex: none; }
  .choice small { display: block; color: var(--muted); }
  .select-all { padding-block: 0; }
</style>
