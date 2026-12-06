import { describe, expect, it } from "vitest";
import { digest } from "../src/domain/canonical.js";
import { commerceFixture, qualifiedCommerceFlow } from "./helpers/commerce.js";

describe("commerce evidence export", () => {
  it("builds a complete redacted manifest with terminal held DeFi evidence", () => {
    const { db, options, input } = commerceFixture();
    const flow = qualifiedCommerceFlow(db, options, input);
    const manifest = flow.exported.manifest;
    expect(flow.exported.export_sha256).toBe(digest(manifest));
    expect(manifest.qualification_status).toBe("qualified");
    expect(manifest.defi_evidence.state).toBe("held");
    expect(manifest.redactions).toContain("private_keys");
    expect(manifest.policy_decisions.length).toBeGreaterThan(0);
    expect(manifest.hcs_references.length).toBeGreaterThan(0);
  });

  it("detects export digest tampering through verify_run", async () => {
    const { db, options, input } = commerceFixture();
    const flow = qualifiedCommerceFlow(db, options, input);
    db.prepare("UPDATE evidence_export SET export_sha256=? WHERE id=?").run(
      "0".repeat(64),
      flow.exported.id,
    );
    const { verifyRun } = await import("../src/domain/verify-run.js");
    expect(() => verifyRun(db, flow.created.run_id, options)).toThrowError(
      /export sha256 does not recompute/,
    );
  });
});
