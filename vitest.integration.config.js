import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'tests/integration_harness.test.js',
      'tests/migration_smoke.test.js',
      'tests/api_smoke.test.js',
      'tests/preview_smoke.test.js',
    ],
    testTimeout: 20000,
    hookTimeout: 20000,
  },
});
