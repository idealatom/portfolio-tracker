import { defineEnvVars } from '@sveltejs/kit/env';

export const variables = defineEnvVars({
  PUBLIC_SUPABASE_URL: { public: true, static: true, schema: (value) => value ?? '' },
  PUBLIC_SUPABASE_ANON_KEY: { public: true, static: true, schema: (value) => value ?? '' },
  PUBLIC_PASSWORD_SIGN_IN: { public: true, static: true, schema: (value) => value ?? 'false' },
  PUBLIC_GOOGLE_SIGN_IN: { public: true, static: true, schema: (value) => value ?? 'true' },
  PUBLIC_DEMO_MODE: { public: true, static: true, schema: (value) => value ?? 'false' }
});
