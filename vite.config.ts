import { sveltekit } from '@sveltejs/kit/vite';
import adapter from '@sveltejs/adapter-node';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vitest/config';
import { iconOrigins } from './src/lib/shared/icon-origins.ts';

export default defineConfig({
  plugins: [sveltekit({
    adapter: adapter(),
    preprocess: vitePreprocess(),
    csp: { mode: 'hash', directives: {
      'default-src': ['self'], 'script-src': ['self'], 'style-src': ['self', 'unsafe-inline'],
      'img-src': ['self', 'data:', ...iconOrigins],
      'connect-src': ['self'], 'font-src': ['self'], 'base-uri': ['self'], 'form-action': ['self'], 'frame-ancestors': ['none']
    } }
  })],
  test: {
    testTimeout: 30_000,
    projects: [
      { extends: true, test: { name: 'node', include: ['tests/**/*.test.ts'], exclude: ['tests/**/*.svelte.test.ts'] } },
      // Tests of runes run on Svelte's browser build, where `$derived` caches and tracks as it does in the app.
      { extends: true, resolve: { conditions: ['browser'] }, test: { name: 'svelte-client', include: ['tests/**/*.svelte.test.ts'], environment: './tests/client/browser-runtime.ts' } }
    ]
  }
});
