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
  "tests/ai_policy.test.js",
  "tests/defi_action.test.js",
  "tests/testnet_defi.test.js",
  "tests/demo_flow.test.js",
  "tests/frontend_quality.test.js",
  "tests/release_restore.test.js",
  "tests/export_integrity.test.js",
  "tests/budget_controls.test.js",
  "tests/security_boundaries.test.js",
  "tests/release_docs.test.js",
  "tests/identity_dashboard.test.js",
  "tests/ens-readback.test.js",
  "tests/hcs-readback.test.js",
  "tests/identity_a11y.test.js",
];
const requestedFiles = process.argv
  .slice(2)
  .filter((arg) => arg.endsWith(".test.js"));

import { existsSync } from "node:fs";

const browserFiles = new Set([
  "tests/demo_flow.test.js",
  "tests/frontend_quality.test.js",
  "tests/identity_a11y.test.js",
  "tests/identity_dashboard.test.js",
  "tests/preview_smoke.test.js",
]);
const chromeAvailable =
  (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) ||
  existsSync("/usr/bin/google-chrome");
function filterBrowser(files) {
  if (chromeAvailable || process.env.PREVIEW_REQUIRE_EXTERNAL) return files;
  return files.filter((file) => !browserFiles.has(file));
}

export default defineConfig({
  test: {
    include: filterBrowser(
      requestedFiles.length > 0 ? requestedFiles : defaultInclude,
    ),
    testTimeout: 15000,
  },
});
