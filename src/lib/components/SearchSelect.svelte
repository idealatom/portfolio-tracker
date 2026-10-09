<script lang="ts" generics="T extends string">
  import { Combobox } from 'bits-ui';
  import EntityIcon from './EntityIcon.svelte';

  let { label, value = $bindable(), options, onchange, disabled = false, required = false, placeholder = 'Select…', hideLabel = false }: {
    label: string;
    value: T;
    options: { value: T; label: string; iconUrl?: string | null }[];
    onchange?: (value: T) => void;
    disabled?: boolean;
    required?: boolean;
    placeholder?: string;
    hideLabel?: boolean;
  } = $props();
  const id = $props.id();
  let query = $state('');
  let open = $state(false);
  let input = $state<HTMLInputElement | null>(null);
  let sorted = $derived([...options].sort((a, b) => a.label.localeCompare(b.label, 'en', { sensitivity: 'base', numeric: true })));
  let filtered = $derived(sorted.filter((option) => option.label.toLowerCase().includes(query.toLowerCase().trim())));
  let selected = $derived(options.find((option) => option.value === value));
  $effect(() => { input?.setCustomValidity(required && !options.some((option) => option.value === value) ? 'Select a value from the list.' : ''); });
</script>

<div class="search-select">
  <label for={id} class:sr-only={hideLabel}>{label}</label>
  <Combobox.Root type="single" value={value} items={sorted} {disabled} allowDeselect={false} bind:open
    onValueChange={(next) => { value = next as T; onchange?.(value); }}
    onOpenChange={(next) => { if (!next) query = ''; }}>
    <div class="select-control" class:has-icon={!!selected?.iconUrl}>
      {#if selected?.iconUrl}<EntityIcon url={selected.iconUrl} label={selected.label} />{/if}
      <Combobox.Input {id} bind:ref={input} {placeholder} aria-label={label} {required} autocomplete="off"
        onclick={() => open = true} oninput={(event) => { query = event.currentTarget.value; open = true; }}>
        {#snippet child({ props })}<input {...props} value={open ? query : selected?.label ?? ''} />{/snippet}
      </Combobox.Input>
      <Combobox.Trigger class="select-toggle" aria-label={`Show ${label.toLowerCase()} options`}><span aria-hidden="true">⌄</span></Combobox.Trigger>
    </div>
    <Combobox.Content class="select-menu" sideOffset={4} preventScroll={false}>
      <Combobox.Viewport class="select-options">
        {#each filtered as option (option.value)}
          <Combobox.Item value={option.value} label={option.label} class="select-option">
            {#snippet children({ selected })}<span class="select-option-label">{#if option.iconUrl}<EntityIcon url={option.iconUrl} label={option.label} />{/if}{option.label}</span>{#if selected}<span aria-hidden="true">✓</span>{/if}{/snippet}
          </Combobox.Item>
        {:else}<div class="select-empty">No matching options</div>{/each}
      </Combobox.Viewport>
    </Combobox.Content>
  </Combobox.Root>
</div>
