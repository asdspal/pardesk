import { defineConfig } from "vitest/config";

const defaultInclude = [
  "tests/harness.test.js",
  "tests/migration_smoke.test.js",
  "tests/capacity_contract.test.js",
  "tests/saucerswap_probe.test.js",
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
