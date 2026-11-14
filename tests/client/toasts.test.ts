import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('toasts', () => {
  beforeEach(() => { vi.resetModules(); });
  const load = async () => (await import('../../src/lib/client/toasts.svelte.ts')).toasts;

  it('stacks separate messages with a duration per kind', async () => {
    const toasts = await load();
    toasts.success('Asset saved.');
    toasts.error('The change could not be saved.', { duration: 0 });
    expect(toasts.items.map(item => [item.kind, item.message, item.duration])).toEqual([['success', 'Asset saved.', 4000], ['error', 'The change could not be saved.', 0]]);
  });

  it('updates a keyed toast in place and restarts its time', async () => {
    const toasts = await load();
    const id = toasts.info('A refresh is already running.', { key: 'refresh' });
    toasts.success('Refresh completed.', { key: 'refresh' });
    expect(toasts.items).toEqual([expect.objectContaining({ id, kind: 'success', message: 'Refresh completed.', revision: 2 })]);
  });

  it('keeps a closed keyed message hidden until its condition is resolved', async () => {
    const toasts = await load();
    toasts.error('Service unavailable.', { key: 'load', duration: 0 });
    toasts.dismiss(toasts.items[0].id, true);
    toasts.error('Service unavailable.', { key: 'load', duration: 0 });
    expect(toasts.items).toEqual([]);
    toasts.error('Session expired.', { key: 'load', duration: 0 });
    expect(toasts.items.map(item => item.message)).toEqual(['Session expired.']);
    toasts.resolve('load');
    toasts.error('Session expired.', { key: 'load', duration: 0 });
    expect(toasts.items.map(item => item.message)).toEqual(['Session expired.']);
  });

  it('drops the oldest self-closing toast first when too many are shown', async () => {
    const toasts = await load();
    toasts.warning('No connection.', { duration: 0 });
    for (const message of ['One', 'Two', 'Three', 'Four']) toasts.success(message);
    expect(toasts.items.map(item => item.message)).toEqual(['No connection.', 'Two', 'Three', 'Four']);
  });

  it('shows toasts in the topmost open dialog and returns them afterwards', async () => {
    const toasts = await load();
    const dialog = {} as HTMLElement;
    const lower = toasts.raise(dialog);
    const upper = toasts.raise({} as HTMLElement);
    upper();
    expect(toasts.hosts).toEqual([dialog]);
    lower();
    expect(toasts.hosts).toEqual([]);
  });
});
