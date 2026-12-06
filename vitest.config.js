import { defineConfig } from "vitest/config";

const defaultInclude = [
  "tests/harness.test.js",
  "tests/migration_smoke.test.js",
  "tests/capacity_contract.test.js",
  "tests/saucerswap_probe.test.js",
  "tests/schema_contract.test.js",
  "tests/verify_run.test.js",
  "tests/result_verification.test.js",
  "tests/ledger_refund.test.js",
  "tests/openapi_contract.test.js",
  "tests/fixture_matrix.test.js",
];
const requestedFiles = process.argv
  .slice(2)
  .filter((arg) => arg.endsWith(".test.js"));

export default defineConfig({
  test: {
    include: requestedFiles.length > 0 ? requestedFiles : defaultInclude,
    testTimeout: 15000,
  },
});
