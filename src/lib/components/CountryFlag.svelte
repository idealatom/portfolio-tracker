<script lang="ts">
  import 'flag-icons/css/flag-icons.min.css';
  let { code }: { code: string } = $props();
</script>

<span class={`fi fi-${code.toLowerCase()}`} aria-hidden="true"></span>
