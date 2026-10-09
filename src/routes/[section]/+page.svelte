<script lang="ts">
  import { page } from '$app/state';
  import Workspace from '#lib/components/Workspace.svelte';
</script>
<Workspace section={page.params.section} />
