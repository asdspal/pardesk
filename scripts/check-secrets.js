import { readFileSync } from "node:fs";
const files = [".env.example", "README.md", "src/config/testnet.js"];
const patterns = [
  /0x[0-9a-fA-F]{64}/,
  /-----BEGIN (?:EC |ED25519 |)PRIVATE KEY-----/,
];
const findings = [];
for (const file of files)
  for (const pattern of patterns)
    if (pattern.test(readFileSync(file, "utf8")))
      findings.push({ file, pattern: String(pattern) });
console.log(
  JSON.stringify(
    { secret_scan: findings.length ? "FAIL" : "PASS", findings },
    null,
    2,
  ),
);
process.exit(findings.length ? 1 : 0);
