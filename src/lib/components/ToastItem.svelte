<script lang="ts">
  import { untrack } from 'svelte';
  import { toasts, type Toast } from '#lib/client/toasts.svelte.ts';
  let { toast }: { toast: Toast } = $props();
  const icons = {
    success: 'M8 12.5l2.7 2.7L16.2 9.6',
    info: 'M12 11v5.5M12 7.6v.01',
    warning: 'M12 7.5v5.5M12 16.4v.01',
    error: 'M9.2 9.2l5.6 5.6M14.8 9.2l-5.6 5.6'
  };
  let hovered = $state(false);
  let focused = $state(false);
  let paused = $derived(hovered || focused);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let remaining = 0;
  let startedAt = 0;

  function start() {
    if (!toast.duration || timer || paused) return;
    startedAt = Date.now();
    timer = setTimeout(() => toasts.dismiss(toast.id), remaining);
  }
  function stop() {
    if (!timer) return;
    clearTimeout(timer);
    timer = undefined;
    remaining -= Date.now() - startedAt;
  }
  // A replaced toast (same key, new message) gets its full time again.
  $effect(() => {
    void toast.revision;
    remaining = toast.duration;
    untrack(start);
    return () => { clearTimeout(timer); timer = undefined; };
  });
  $effect(() => { if (paused) untrack(stop); else untrack(start); });
  function act() {
    const action = toast.action;
    toasts.dismiss(toast.id);
    void action?.run();
  }
</script>

<div class="toast {toast.kind}" role={toast.kind === 'error' ? 'alert' : 'status'} aria-atomic="true"
  onpointerenter={() => hovered = true} onpointerleave={() => hovered = false}
  onfocusin={() => focused = true} onfocusout={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) focused = false; }}>
  <span class="toast-icon" aria-hidden="true">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d={icons[toast.kind]} /></svg>
  </span>
  <div class="toast-body">
    {#if toast.title}<strong>{toast.title}</strong>{/if}
    <p>{toast.message}</p>
    {#if toast.action}<button type="button" class="toast-action" onclick={act}>{toast.action.label}</button>{/if}
  </div>
  <button type="button" class="toast-close" aria-label="Dismiss notification" onclick={() => toasts.dismiss(toast.id, true)}>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17" /></svg>
  </button>
  {#if toast.duration}
    {#key toast.revision}<span class="toast-timer" class:paused style:animation-duration={`${toast.duration}ms`} aria-hidden="true"></span>{/key}
  {/if}
</div>

<style>
  .toast {
    --tone: var(--accent); --tone-bg: var(--accent-soft);
    position: relative; overflow: hidden;
    display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: start; gap: 12px;
    padding: 13px 8px 13px 14px;
    background: var(--surface-raised); color: var(--ink);
    border: 1px solid var(--line); border-radius: 10px;
    box-shadow: var(--shadow-pop), inset 3px 0 0 var(--tone);
    font-size: 13px; line-height: 1.5;
  }
  .toast.success { --tone: var(--success-ink); --tone-bg: var(--success-bg); }
  .toast.warning { --tone: var(--warning-ink); --tone-bg: var(--warning-bg); }
  .toast.error { --tone: var(--error-ink); --tone-bg: var(--error-bg); }
  .toast-icon {
    width: 26px; height: 26px; border-radius: 50%; display: grid; place-items: center;
    color: var(--tone); background: var(--tone-bg); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--tone) 28%, transparent);
  }
  .toast-icon svg { width: 16px; height: 16px; }
  .toast-body { padding-top: 2px; overflow-wrap: anywhere; }
  .toast-body strong { display: block; font-weight: 650; }
  .toast-body strong + p { color: var(--muted); font-size: 12px; }
  .toast-action {
    margin-top: 6px; padding: 0; min-height: 28px; border: 0; background: transparent;
    color: var(--tone); font: inherit; font-size: 12px; font-weight: 650;
  }
  .toast-action:hover { text-decoration: underline; text-underline-offset: 3px; }
  .toast-close {
    width: 30px; height: 30px; margin-top: -2px; display: grid; place-items: center;
    border: 0; border-radius: 6px; padding: 0; background: transparent; color: var(--icon);
  }
  .toast-close:hover { background: var(--hover); color: var(--ink); }
  .toast-close svg { width: 15px; height: 15px; }
  .toast-timer {
    position: absolute; left: 0; right: 0; bottom: 0; height: 2px;
    background: var(--tone); opacity: .45; transform-origin: left;
    animation: toast-timer linear forwards;
  }
  .toast-timer.paused { animation-play-state: paused; }
  @keyframes toast-timer { from { transform: scaleX(1); } to { transform: scaleX(0); } }
</style>
