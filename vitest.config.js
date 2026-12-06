import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'tests/harness.test.js',
      'tests/migration_smoke.test.js',
      'tests/capacity_contract.test.js',
      'tests/saucerswap_probe.test.js',
    ],
    testTimeout: 15000,
  },
});
