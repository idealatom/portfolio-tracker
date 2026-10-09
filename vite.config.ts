import { sveltekit } from '@sveltejs/kit/vite';
import adapter from '@sveltejs/adapter-static';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vitest/config';
import { iconOrigins } from './src/lib/shared/icon-origins.ts';

export default defineConfig({
  plugins: [sveltekit({
    adapter: adapter({ fallback: 'index.html' }),
    preprocess: vitePreprocess(),
    csp: { mode: 'hash', directives: {
      'default-src': ['self'], 'script-src': ['self'], 'style-src': ['self', 'unsafe-inline'],
      'img-src': ['self', 'data:', ...iconOrigins],
      'connect-src': ['self', 'https://*.supabase.co', 'wss://*.supabase.co'], 'font-src': ['self'], 'base-uri': ['self'], 'form-action': ['self']
    } }
  })],
  test: { include: ['tests/**/*.test.ts'], testTimeout: 30_000 }
});
