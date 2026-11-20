<script lang="ts">
  import { jurisdictionOptions, countryName } from '#lib/domain/countries.ts';
  import SearchSelect from './SearchSelect.svelte';

  let { value = $bindable(), inherited }: { value?: string | null; inherited?: string | null } = $props();
  let fallback = $derived(inherited ? `Account country · ${countryName(inherited)}` : 'Unspecified');
</script>

<SearchSelect label="Country / jurisdiction" value={value ?? ''} onchange={code => value = code || null}
  options={[{ value: '', label: fallback, countryCode: inherited ?? undefined }, ...jurisdictionOptions]} resetValue="" />
