import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "tests/integration_harness.test.js",
      "tests/migration_smoke.test.js",
      "tests/api_smoke.test.js",
      "tests/preview_smoke.test.js",
      "tests/schema_contract.test.js",
      "tests/verify_run.test.js",
      "tests/result_verification.test.js",
      "tests/ledger_refund.test.js",
      "tests/openapi_contract.test.js",
      "tests/fixture_matrix.test.js",
    ],
    testTimeout: 20000,
    hookTimeout: 20000,
  },
});
