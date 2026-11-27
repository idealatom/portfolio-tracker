<script lang="ts">
  import { jurisdictionName, jurisdictionOptions, UNSPECIFIED } from '#lib/domain/jurisdictions.ts';
  import SearchSelect from './SearchSelect.svelte';

  /**
   * `fallback` is the jurisdiction that applies while none is chosen: the account's for a position, the account kind's
   * default for an account. Clearing the choice removes the field rather than storing an empty value.
   */
  let { value = $bindable(), fallback, from }: { value?: string; fallback: string; from: 'account' | 'default' } = $props();
  let unset = $derived(fallback === UNSPECIFIED ? 'Unspecified' : `${from === 'account' ? 'From account' : 'Default'} · ${jurisdictionName(fallback)}`);
  const choices = jurisdictionOptions.map(option => ({ ...option, jurisdiction: option.value }));
</script>

<SearchSelect label="Country / Jurisdiction" value={value ?? ''} onchange={key => value = key || undefined} sort={false} resetValue=""
  options={[{ value: '', label: unset, jurisdiction: fallback }, ...choices]} />
