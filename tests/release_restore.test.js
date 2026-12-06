import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { verifyRun } from "../src/domain/verify-run.js";
import {
  createEncryptedSnapshot,
  restoreEncryptedSnapshot,
} from "../src/ops/snapshot.js";
import { commerceFixture, qualifiedCommerceFlow } from "./helpers/commerce.js";

describe("clean snapshot restore", () => {
  it("restores an encrypted snapshot into an empty destination with evidence links intact", () => {
    const { db, options, input } = commerceFixture();
    const flow = qualifiedCommerceFlow(db, options, input);
    const dir = mkdtempSync(join(tmpdir(), "pardesk-snap-"));
    const snapshotPath = join(dir, "snapshot.json");
    const meta = createEncryptedSnapshot(db, snapshotPath, {
      keyRef: "fixture-test-key",
    });
    expect(meta.plaintext_sha256).toMatch(/^[0-9a-f]{64}$/);

    const plaintext = restoreEncryptedSnapshot(snapshotPath, {
      keyRef: "fixture-test-key",
    });
    const restored = new Database(plaintext);
    const runCount = restored
      .prepare("SELECT count(*) count FROM demo_run")
      .get().count;
    expect(runCount).toBeGreaterThan(0);
    const quoteCount = restored
      .prepare("SELECT count(*) count FROM quote WHERE run_id=?")
      .get(flow.created.run_id).count;
    expect(quoteCount).toBe(1);
    const exportRow = restored
      .prepare("SELECT * FROM evidence_export WHERE run_id=?")
      .get(flow.created.run_id);
    expect(exportRow.export_sha256).toBe(flow.exported.export_sha256);
    // hash chain linkage survives
    const events = restored
      .prepare(
        "SELECT * FROM audit_event WHERE run_id=? ORDER BY sequence_number",
      )
      .all(flow.created.run_id);
    expect(events.length).toBeGreaterThan(0);
    for (let i = 1; i < events.length; i += 1) {
      expect(events[i].prev_hash).toBe(events[i - 1].event_hash);
    }
    // verify_run passes on the restored projection
    expect(() =>
      verifyRun(restored, flow.created.run_id, options),
    ).not.toThrow();
    restored.close();
  });

  it("detects tampered snapshot ciphertext", () => {
    const { db, options, input } = commerceFixture();
    qualifiedCommerceFlow(db, options, input);
    const dir = mkdtempSync(join(tmpdir(), "pardesk-snap-"));
    const snapshotPath = join(dir, "snapshot.json");
    createEncryptedSnapshot(db, snapshotPath, { keyRef: "fixture-test-key" });
    const envelope = JSON.parse(readFileSync(snapshotPath, "utf8"));
    envelope.ciphertext = Buffer.from(envelope.ciphertext, "base64")
      .map((byte, index) => (index === 0 ? byte ^ 1 : byte))
      .toString("base64");
    writeFileSync(snapshotPath, JSON.stringify(envelope));
    expect(() =>
      restoreEncryptedSnapshot(snapshotPath, { keyRef: "fixture-test-key" }),
    ).toThrowError();
  });

  it("redaction metadata survives restore", () => {
    const { db, options, input } = commerceFixture();
    const flow = qualifiedCommerceFlow(db, options, input);
    const dir = mkdtempSync(join(tmpdir(), "pardesk-snap-"));
    const snapshotPath = join(dir, "snapshot.json");
    createEncryptedSnapshot(db, snapshotPath, { keyRef: "fixture-test-key" });
    const plaintext = restoreEncryptedSnapshot(snapshotPath, {
      keyRef: "fixture-test-key",
    });
    const restored = new Database(plaintext);
    const exportRow = restored
      .prepare("SELECT * FROM evidence_export WHERE run_id=?")
      .get(flow.created.run_id);
    const manifest = JSON.parse(exportRow.manifest_json);
    expect(manifest.redactions).toContain("private_keys");
    expect(JSON.stringify(manifest)).not.toMatch(/302e020100/);
    restored.close();
  });
});
