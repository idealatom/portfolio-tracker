<script lang="ts">
  import { isDecimal } from '#lib/domain/index.ts';
  let { value = $bindable(), required = false, placeholder = '0.00', allowNegative = false, class: className = '' }: { value?: string | null; required?: boolean; placeholder?: string; allowNegative?: boolean; class?: string } = $props();
  const id = $props.id();
  let input: HTMLInputElement;
  let error = $state('');
  let formatError = $derived(value && !isDecimal(value, allowNegative) ? `${allowNegative ? 'Enter a number.' : 'Enter zero or a positive number.'} Use a dot for decimals, for example 1.50.` : '');
  $effect(() => { value; required; allowNegative; input?.setCustomValidity(formatError); error = ''; });
</script>

<input bind:this={input} bind:value inputmode="decimal" {required} {placeholder} class={className || undefined}
  aria-invalid={error ? true : undefined} aria-describedby={error ? id : undefined}
  oninvalid={(event) => {
    event.preventDefault();
    input.setCustomValidity(formatError);
    error = formatError || 'This field is required.';
    // Fieldsets also match :invalid, so look for the first invalid control itself.
    if (input.form?.querySelector('input:invalid, select:invalid, textarea:invalid') === input) {
      input.closest('details')?.setAttribute('open', '');
      input.focus();
    }
  }} />
{#if error}<small {id} class="form-error" role="alert">{error}</small>{/if}
