<script lang="ts" generics="T extends string | string[]">
  import { Combobox } from 'bits-ui';
  import EntityIcon from './EntityIcon.svelte';
  import JurisdictionIcon from './JurisdictionIcon.svelte';
  import CurrencyFlags from './CurrencyFlags.svelte';
  import TypeIcon from './TypeIcon.svelte';
  import { matchOptions } from './display';
  import type { Instrument } from '#lib/domain/types.ts';

  let { label, value = $bindable(), options, onchange, onquery, disabled = false, required = false, placeholder = 'Select…', hideLabel = false, resetValue, sort = true }: {
    label: string;
    value: T;
    /** `type` shows the line icon of an asset type or category, `jurisdiction` a flag or jurisdiction mark; consecutive options with the same `group` sit under its heading. */
    options: { value: string; label: string; iconUrl?: string | null; website?: string | null; chainId?: string; currency?: string; jurisdiction?: string; instrument?: Instrument; type?: string; group?: string }[];
    onchange?: (value: T) => void;
    onquery?: (query: string) => void;
    disabled?: boolean;
    required?: boolean;
    placeholder?: string;
    hideLabel?: boolean;
    resetValue?: T;
    /** Keep the given option order instead of sorting alphabetically. */
    sort?: boolean;
  } = $props();
  const id = $props.id();
  let query = $state('');
  let open = $state(false);
  let input = $state<HTMLInputElement | null>(null);
  let multiple = $derived(Array.isArray(value));
  let sorted = $derived(!sort ? options : [...options].sort((a, b) => a.label.localeCompare(b.label, 'en', { sensitivity: 'base', numeric: true })));
  let filtered = $derived(onquery ? sorted : matchOptions(sorted, query));
  let sections = $derived(filtered.reduce<{ group?: string; options: typeof filtered }[]>((list, option) => {
    const last = list.at(-1);
    if (last && last.group === option.group) last.options.push(option);
    else list.push({ group: option.group, options: [option] });
    return list;
  }, []));
  let selected = $derived(sorted.filter((option) => Array.isArray(value) ? value.includes(option.value) : option.value === value));
  let neutral = $derived(resetValue ?? (multiple ? [] : options.find(option => ['', 'all', 'none'].includes(option.value))?.value));
  let canReset = $derived(!disabled && neutral !== undefined && (Array.isArray(value) ? value.length > 0 : value !== neutral));
  let selectedLabel = $derived(selected.length ? selected.map(option => option.label).join(', ') : '');
  let selectedIcon = $derived(!open && selected.length === 1 ? selected[0] : undefined);
  function update(next: T) { value = next; onchange?.(next); }
  let rootProps = $derived(Array.isArray(value)
    ? { type: 'multiple' as const, value, onValueChange: (next: string[]) => update(next as T) }
    : { type: 'single' as const, value: value as string, onValueChange: (next: string) => update(next as T) });
  $effect(() => { input?.setCustomValidity(required && !selected.length ? 'Select a value from the list.' : ''); });
</script>

{#snippet optionIcon(option: typeof options[number])}
  {#if option.type}<span class="select-type-icon"><TypeIcon type={option.type} /></span>
  {:else if option.jurisdiction}<JurisdictionIcon jurisdiction={option.jurisdiction} />
  {:else if option.currency}<span class="select-currency-icon"><CurrencyFlags currency={option.currency} /></span>
  {:else if option.iconUrl !== undefined || option.website !== undefined || option.chainId || option.instrument}<EntityIcon url={option.iconUrl} website={option.website} chainId={option.chainId} instrument={option.instrument} label={option.instrument?.symbol || option.label} />{/if}
{/snippet}

{#snippet item(option: typeof options[number])}
  <Combobox.Item value={option.value} label={option.label} class="select-option">
    {#snippet children({ selected })}<span class="select-option-label">{@render optionIcon(option)}{option.label}</span>{#if multiple}<span class="select-check" class:checked={selected} aria-hidden="true">{selected ? '✓' : ''}</span>{:else if selected}<span aria-hidden="true">✓</span>{/if}{/snippet}
  </Combobox.Item>
{/snippet}

<div class="search-select">
  <label for={id} class:sr-only={hideLabel}>{label}</label>
  <Combobox.Root {...rootProps} items={sorted} {disabled} allowDeselect={multiple} bind:open
    onOpenChange={(next) => { if (!next) query = ''; }}>
    <div class="select-control" class:has-icon={!!selectedIcon && (selectedIcon.iconUrl !== undefined || selectedIcon.website !== undefined || !!selectedIcon.chainId || !!selectedIcon.jurisdiction || !!selectedIcon.currency || !!selectedIcon.instrument || !!selectedIcon.type)} class:has-reset={canReset}>
      {#if selectedIcon}<span class="select-leading-icon">{@render optionIcon(selectedIcon)}</span>{/if}
      <Combobox.Input {id} bind:ref={input} {placeholder} aria-label={label} {required} autocomplete="off"
        onclick={() => open = true} oninput={(event) => { query = event.currentTarget.value; onquery?.(query); open = true; }}>
        {#snippet child({ props })}<input {...props} value={open ? query : selectedLabel} />{/snippet}
      </Combobox.Input>
      {#if canReset}<button type="button" class="select-reset" aria-label={`Reset ${label.toLowerCase()}`} onclick={() => { update(neutral as T); query = ''; open = false; }}>×</button>{/if}
      <Combobox.Trigger class="select-toggle" aria-label={`Show ${label.toLowerCase()} options`}><span class="select-chevron" aria-hidden="true"></span></Combobox.Trigger>
    </div>
    <Combobox.Content class="select-menu" sideOffset={4} preventScroll={false}>
      <Combobox.Viewport class="select-options">
        {#each sections as section, index (index)}
          {#if section.group}
            <Combobox.Group class="select-group"><Combobox.GroupHeading class="select-group-heading">{section.group}</Combobox.GroupHeading>{#each section.options as option (option.value)}{@render item(option)}{/each}</Combobox.Group>
          {:else}{#each section.options as option (option.value)}{@render item(option)}{/each}{/if}
        {:else}<div class="select-empty">No matching options</div>{/each}
      </Combobox.Viewport>
    </Combobox.Content>
  </Combobox.Root>
</div>
