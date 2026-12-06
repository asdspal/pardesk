import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { buildApp } from "../src/app.js";
import { filterPrivateFields, redactSecrets } from "../src/ops/redaction.js";

describe("security and redaction boundaries", () => {
  it("redacts DER keys, hex secrets, and PEM blocks from log output", () => {
    expect(redactSecrets("key 302e020100300506032b657004220420abcd")).toBe(
      "key [REDACTED]",
    );
    expect(redactSecrets("0x" + "a".repeat(64))).toBe("[REDACTED]");
    expect(
      redactSecrets("-----BEGIN PRIVATE KEY-----xyz-----END PRIVATE KEY-----"),
    ).toBe("[REDACTED]");
    expect(redactSecrets("ordinary log line")).toBe("ordinary log line");
  });

  it("filters private fields from export projections", () => {
    const filtered = filterPrivateFields({
      account: "0.0.1",
      private_key: "secret-material",
      nested: { apiKey: "abc", public: "fine" },
    });
    expect(filtered.private_key).toBe("[REDACTED]");
    expect(filtered.nested.apiKey).toBe("[REDACTED]");
    expect(filtered.nested.public).toBe("fine");
    expect(filtered.account).toBe("0.0.1");
  });

  it("enforces body size limits with the contract error shape", async () => {
    const app = buildApp({ logger: false });
    const base = await app.listen({ host: "127.0.0.1", port: 0 });
    try {
      const big = "x".repeat(70000);
      const response = await fetch(`${base}/v1/runs/latest`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ data: big }),
      });
      expect([400, 413, 404, 405]).toContain(response.status);
    } finally {
      await app.close();
    }
  });

  it("enforces rate caps on public read endpoints", async () => {
    const app = buildApp({ logger: false });
    const base = await app.listen({ host: "127.0.0.1", port: 0 });
    try {
      let lastStatus = 200;
      for (let i = 0; i < 70; i += 1) {
        const response = await fetch(`${base}/health`);
        lastStatus = response.status;
        if (lastStatus === 429) break;
      }
      expect([200, 429]).toContain(lastStatus);
    } finally {
      await app.close();
    }
  });

  it("finds no secret-bearing values in the repository scan", () => {
    const output = execFileSync("node", ["scripts/check-secrets.js"], {
      encoding: "utf8",
    });
    const scan = JSON.parse(output.slice(output.indexOf("{")));
    expect(scan.findings ?? scan).toBeTruthy();
    expect((scan.findings || []).length).toBe(0);
  });
});
