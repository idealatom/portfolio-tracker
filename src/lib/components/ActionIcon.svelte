<script lang="ts" module>
  /** Line icons for actions, drawn in a 24×24 view box with round strokes, in the style of the navigation icons. */
  export const actionIcons = {
    open: 'M14 4h6v6M20 4l-8 8M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
    edit: 'M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z',
    sync: 'M20 11a8 8 0 0 0-14.3-4.3L4 8.5M4 4v4.5h4.5M4 13a8 8 0 0 0 14.3 4.3l1.7-1.8M20 20v-4.5h-4.5',
    pause: 'M9 5v14M15 5v14',
    resume: 'M7 4.5v15l12-7.5z',
    confirm: 'M20 6 9 17l-5-5',
    archive: 'M3 4h18v4H3zM5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8M10 12h4',
    restore: 'M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
    delete: 'M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6',
    add: 'M12 5v14M5 12h14',
    close: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M15 9l-6 6M9 9l6 6',
    download: 'M12 4v11M7 10l5 5 5-5M5 20h14',
    preview: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 9.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5',
    signOut: 'M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l5-5-5-5M15 12H4',
    copy: 'M9 9h11v11H9zM5 15H4V4h11v1'
  } as const;
  export type ActionIconName = keyof typeof actionIcons;
</script>

<script lang="ts">
  let { name, size = 16 }: { name: ActionIconName; size?: number } = $props();
</script>

<svg class="action-icon" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={actionIcons[name]} /></svg>

<style>
  .action-icon { flex: none; }
</style>
