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
      "tests/testnet_access.test.js",
      "tests/ens_identity.test.js",
      "tests/hcs_chain.test.js",
      "tests/quote_signature.test.js",
      "tests/service_delivery.test.js",
      "tests/refund_ledger.test.js",
      "tests/qualification.test.js",
      "tests/service_settlement.test.js",
      "tests/service_export.test.js",
      "tests/defi_signal.test.js",
      "tests/identity_dashboard.test.js",
      "tests/ens-readback.test.js",
      "tests/hcs-readback.test.js",
      "tests/identity_a11y.test.js",
    ],
    testTimeout: 20000,
    hookTimeout: 20000,
  },
});
