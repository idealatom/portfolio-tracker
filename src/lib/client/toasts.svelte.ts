export type ToastKind = 'success' | 'info' | 'warning' | 'error';
export type ToastAction = { label: string; run: () => unknown };
export type ToastOptions = {
  title?: string;
  /** A toast with a key replaces the shown toast with the same key instead of stacking another one. */
  key?: string;
  action?: ToastAction;
  /** Milliseconds before the toast closes itself; 0 keeps it until it is closed or resolved. */
  duration?: number;
};
export type Toast = { id: number; kind: ToastKind; message: string; title?: string; key?: string; action?: ToastAction; duration: number; revision: number };

const durations: Record<ToastKind, number> = { success: 4000, info: 6000, warning: 8000, error: 10000 };
const limit = 4;

export const toasts = new class {
  items = $state<Toast[]>([]);
  /** Elements the toaster renders inside, topmost last: a modal dialog makes everything outside it inert. */
  hosts = $state<HTMLElement[]>([]);
  private next = 1;
  /** Keyed messages the person closed; they stay hidden until the condition is resolved or the message changes. */
  private closed = new Map<string, string>();

  show(kind: ToastKind, message: string, options: ToastOptions = {}) {
    const { key } = options;
    if (key && this.closed.get(key) === message) return;
    if (key) this.closed.delete(key);
    const current = key ? this.items.find(item => item.key === key) : undefined;
    const toast: Toast = { ...options, id: current?.id ?? this.next++, kind, message, duration: options.duration ?? durations[kind], revision: (current?.revision ?? 0) + 1 };
    if (current) { this.items = this.items.map(item => item.id === current.id ? toast : item); return toast.id; }
    const items = [...this.items, toast];
    // Over the limit, the oldest toast that would close by itself goes first; lasting ones stay.
    while (items.length > limit) {
      const oldest = items.findIndex(item => item.duration > 0);
      items.splice(oldest >= 0 && oldest < items.length - 1 ? oldest : 0, 1);
    }
    this.items = items;
    return toast.id;
  }

  success(message: string, options?: ToastOptions) { return this.show('success', message, options); }
  info(message: string, options?: ToastOptions) { return this.show('info', message, options); }
  warning(message: string, options?: ToastOptions) { return this.show('warning', message, options); }
  error(message: string, options?: ToastOptions) { return this.show('error', message, options); }

  /** Removes a toast. Closing a keyed toast by hand keeps the same message from coming back until it is resolved. */
  dismiss(id: number, byPerson = false) {
    const toast = this.items.find(item => item.id === id);
    if (!toast) return;
    if (byPerson && toast.key) this.closed.set(toast.key, toast.message);
    this.items = this.items.filter(item => item.id !== id);
  }

  /** The condition behind a keyed toast is over: remove it and let it show again next time. */
  resolve(key: string) {
    this.closed.delete(key);
    if (this.items.some(item => item.key === key)) this.items = this.items.filter(item => item.key !== key);
  }

  clear() {
    this.items = [];
    this.closed.clear();
  }

  /** Renders toasts inside `host` (an open modal dialog) until the returned cleanup runs. */
  raise(host: HTMLElement) {
    this.hosts = [...this.hosts, host];
    return () => { this.hosts = this.hosts.filter(item => item !== host); };
  }
}();
