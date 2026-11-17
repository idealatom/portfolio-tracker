import { defineEnvVars } from '@sveltejs/kit/env';

export const variables = defineEnvVars({
  PUBLIC_DEMO_MODE: { public: true, static: true, schema: (value) => value ?? 'false' }
});
