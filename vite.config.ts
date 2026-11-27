import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { sveltekit } from '@sveltejs/kit/vite';
import adapter from '@sveltejs/adapter-node';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vitest/config';
import { iconOrigins } from './src/lib/shared/icon-origins.ts';

/** app.html sets the theme in an inline script before the app loads. The policy is a response header, so it names that script's hash. */
const themeScript = /<script>([\s\S]*?)<\/script>/.exec(readFileSync('src/app.html', 'utf8'))![1];
const themeScriptHash = `sha256-${createHash('sha256').update(themeScript).digest('base64')}` as const;

export default defineConfig({
  plugins: [sveltekit({
    adapter: adapter(),
    preprocess: vitePreprocess(),
    // The app is a dashboard left open for days, often visible the whole time, so it looks for a new build more often than the hourly default.
    version: { pollInterval: 5 * 60_000 },
    csp: { mode: 'hash', directives: {
      'default-src': ['self'], 'script-src': ['self', themeScriptHash], 'style-src': ['self', 'unsafe-inline'],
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
