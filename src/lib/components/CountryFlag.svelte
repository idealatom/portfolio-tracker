<script lang="ts">
  import 'flag-icons/css/flag-icons.min.css';
  let { code }: { code: string } = $props();
</script>

<span class={`country-flag fi fis fi-${code.toLowerCase()}`} aria-hidden="true"></span>

<style>
  .country-flag {
    font-size: 20px;
    width: 1em;
    height: 1em;
    flex: none;
    border-radius: 50%;
    box-shadow: inset 0 0 0 1px var(--line);
  }
</style>
