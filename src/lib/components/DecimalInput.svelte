<script lang="ts">
  import { isDecimal } from '#lib/domain/index.ts';
  let { value = $bindable(), required = false, placeholder = '0.00', allowNegative = false }: { value?: string | null; required?: boolean; placeholder?: string; allowNegative?: boolean } = $props();
  const id = $props.id();
  let input: HTMLInputElement;
  let error = $state('');
  let formatError = $derived(value && !isDecimal(value, allowNegative) ? `${allowNegative ? 'Enter a number.' : 'Enter zero or a positive number.'} Use a dot for decimals, for example 1.50.` : '');
  $effect(() => { value; required; allowNegative; input?.setCustomValidity(formatError); error = ''; });
</script>

<input bind:this={input} bind:value inputmode="decimal" {required} {placeholder}
  aria-invalid={error ? true : undefined} aria-describedby={error ? id : undefined}
  oninvalid={(event) => {
    event.preventDefault();
    input.setCustomValidity(formatError);
    error = formatError || 'This field is required.';
    if (input.form?.querySelector(':invalid') === input) {
      input.closest('details')?.setAttribute('open', '');
      input.focus();
    }
  }} />
{#if error}<small {id} class="form-error" role="alert">{error}</small>{/if}
