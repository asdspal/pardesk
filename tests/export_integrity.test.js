import { describe, expect, it } from "vitest";
import { digest } from "../src/domain/canonical.js";
import { verifyRun } from "../src/domain/verify-run.js";
import { commerceFixture, qualifiedCommerceFlow } from "./helpers/commerce.js";

describe("redacted evidence export integrity", () => {
  it("recomputes the manifest digest with all required fields", () => {
    const { db, options, input } = commerceFixture();
    const flow = qualifiedCommerceFlow(db, options, input);
    const manifest = flow.exported.manifest;
    expect(flow.exported.export_sha256).toBe(digest(manifest));
    for (const field of [
      "run_id",
      "generated_at",
      "request_digest",
      "terms_digest",
      "receipt",
      "policy_decisions",
      "hcs_references",
      "liveness",
      "qualification_status",
      "redactions",
    ]) {
      expect(manifest[field], `missing ${field}`).toBeDefined();
    }
    expect(manifest.receipt.tx_id).toBeTruthy();
    expect(Array.isArray(manifest.liveness)).toBe(true);
    expect(manifest.hcs_references.length).toBeGreaterThan(0);
    expect(manifest.liveness[0].state).toBe("mocked");
  });

  it("redacts private bodies and never embeds key material", () => {
    const { db, options, input } = commerceFixture();
    const flow = qualifiedCommerceFlow(db, options, input);
    const serialized = JSON.stringify(flow.exported.manifest);
    expect(serialized).not.toMatch(/302e020100/);
    expect(serialized).not.toMatch(/PRIVATE KEY/);
    expect(serialized).not.toMatch(/"private_request_json":\s*\{/);
    expect(serialized).not.toMatch(/"private_result_json":\s*\{/);
    expect(flow.exported.manifest.redactions.length).toBeGreaterThan(0);
  });

  it("detects tampered digests through verify_run", () => {
    const { db, options, input } = commerceFixture();
    const flow = qualifiedCommerceFlow(db, options, input);
    db.prepare("UPDATE evidence_export SET export_sha256=? WHERE id=?").run(
      "f".repeat(64),
      flow.exported.id,
    );
    expect(() => verifyRun(db, flow.created.run_id, options)).toThrowError(
      /export sha256 does not recompute/,
    );
  });

  it("marks incomplete exports explicitly instead of claiming completeness", async () => {
    const { db, options, input } = commerceFixture();
    const { createServiceRequestAndQuote } =
      await import("../src/commerce/commerce.js");
    const partial = createServiceRequestAndQuote(db, input, options);
    const { buildEvidenceExport } = await import("../src/commerce/commerce.js");
    expect(() => buildEvidenceExport(db, partial.run_id, options)).toThrowError(
      /EXPORT_INCOMPLETE/,
    );
  });

  it("includes the terminal held companion DeFi evidence", () => {
    const { db, options, input } = commerceFixture();
    const flow = qualifiedCommerceFlow(db, options, input);
    const defi = flow.exported.manifest.defi_evidence;
    expect(defi.state).toBe("held");
    expect(defi.terminal).toBe(true);
    expect(defi.reason_code).toBeTruthy();
  });
});
