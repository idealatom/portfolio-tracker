import type { Environment } from 'vitest/runtime';

/**
 * Node with the browser build of Svelte. A test file that names this environment gets its imports compiled for the
 * client, so `$derived` caches and tracks as it does in the app. Node's own environment compiles them for the server,
 * where a `$derived` value is computed again on every read.
 */
export default {
  name: 'svelte-client',
  viteEnvironment: 'client',
  setup: () => ({ teardown() {} })
} satisfies Environment;
