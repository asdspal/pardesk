import { describe, expect, it } from "vitest";
import {
  insertAudit,
  createValidCommerceFixture,
  expectReason,
} from "./helpers/domain-fixture.js";
import { verifyRun } from "../src/domain/verify-run.js";
import { transition } from "../src/domain/transition.js";
import { digest } from "../src/domain/canonical.js";

function fixture(options) {
  return createValidCommerceFixture(options);
}

describe("verify_run application integrity boundary", () => {
  it("accepts the complete valid migration-built fixture", () => {
    const f = fixture();
    expect(verifyRun(f.db, f.runId, f)).toEqual({ ok: true, run_id: f.runId });
  });

  it("rejects a wrong settlement payer with a named reason", () => {
    const f = fixture({ settlementPayer: "0.0.attacker" });
    expectReason(
      () => verifyRun(f.db, f.runId, f),
      "SETTLEMENT_PAYER_MISMATCH",
    );
  });

  it("rejects a wrong recipient with a named reason", () => {
    const f = fixture({ settlementRecipient: "0.0.attacker" });
    expectReason(
      () => verifyRun(f.db, f.runId, f),
      "SETTLEMENT_ECONOMICS_MISMATCH",
    );
  });

  it("rejects an arbitrary settlement action digest", () => {
    const f = fixture();
    f.db
      .prepare("UPDATE settlement SET action_digest=? WHERE id=?")
      .run(digest({ arbitrary: true }), "settlement-1");
    expectReason(
      () => verifyRun(f.db, f.runId, f),
      "SETTLEMENT_ACTION_DIGEST_MISMATCH",
    );
  });

  it("rejects a mismatched policy decision", () => {
    const f = fixture({ policyDecision: "reject" });
    expectReason(
      () => verifyRun(f.db, f.runId, f),
      "SETTLEMENT_POLICY_MISMATCH",
    );
  });

  it("rejects a tampered canonical result even when its old hash remains", () => {
    const f = fixture();
    f.db
      .prepare("UPDATE service_result SET canonical_json=? WHERE id=?")
      .run(JSON.stringify({ tampered: true }), "result-1");
    expectReason(() => verifyRun(f.db, f.runId, f), "RESULT_DIGEST_MISMATCH");
  });

  it("rejects an invalid quote signature instead of trusting signer text", () => {
    const f = fixture({ quoteSignature: "0".repeat(128) });
    expectReason(
      () => verifyRun(f.db, f.runId, f),
      "INVALID_ED25519_SIGNATURE",
    );
  });

  it("rejects a broken audit chain link", () => {
    const f = fixture();
    insertAudit(
      f.db,
      "ledger",
      { x: 1 },
      { runId: f.runId, prevHash: "0".repeat(64), txId: "hcs-tx-2" },
    );
    expectReason(
      () => verifyRun(f.db, f.runId, f),
      "AUDIT_CHAIN_PREVIOUS_MISMATCH",
    );
  });
});

describe("transactional transition service", () => {
  it("rejects an illegal terminal settlement transition before mutation", () => {
    const f = fixture();
    expectReason(
      () => transition(f.db, "settlement", "settlement-1", "failed", {}, f),
      "ILLEGAL_STATE_TRANSITION",
    );
    expect(
      f.db
        .prepare("SELECT status FROM settlement WHERE id=?")
        .get("settlement-1").status,
    ).toBe("confirmed");
  });

  it("rejects unsupported resources and unknown columns with named 409 reasons", () => {
    const f = fixture();
    expectReason(
      () => transition(f.db, "service_request", "req-1", "quoted", {}, f),
      "UNSUPPORTED_STATE_TABLE",
    );
    expectReason(
      () =>
        transition(
          f.db,
          "audit_event",
          "event-result",
          "observed",
          { unknown: 1 },
          f,
        ),
      "ILLEGAL_STATE_TRANSITION",
    );
  });

  it("commits a valid audit observation transition after verification", () => {
    const f = fixture();
    insertAudit(
      f.db,
      "ledger",
      { ledger: 1 },
      {
        runId: f.runId,
        id: "event-ledger",
        txId: null,
        state: "pending",
        observedAt: null,
      },
    );
    const changed = transition(
      f.db,
      "audit_event",
      "event-ledger",
      "observed",
      { tx_id: "hcs-tx-2", observed_at: "1760000005.000000000" },
      f,
    );
    expect(changed.state).toBe("observed");
    expect(verifyRun(f.db, f.runId, f).ok).toBe(true);
  });

  it("appends evidence_state_changed for stale evidence and verifies the chain", () => {
    const f = fixture();
    insertAudit(
      f.db,
      "ledger",
      { ledger: "stale-me" },
      {
        runId: f.runId,
        id: "event-stale",
        txId: null,
        state: "pending",
        observedAt: null,
      },
    );
    transition(
      f.db,
      "audit_event",
      "event-stale",
      "observed",
      { tx_id: "hcs-stale", observed_at: "1760000006.000000000" },
      f,
    );
    const changed = transition(
      f.db,
      "audit_event",
      "event-stale",
      "stale",
      {},
      f,
    );
    expect(changed.state).toBe("stale");
    const transitionEvent = f.db
      .prepare(
        "SELECT * FROM audit_event WHERE event_type='evidence_state_changed' ORDER BY sequence_number DESC LIMIT 1",
      )
      .get();
    expect(transitionEvent).toBeTruthy();
    expect(verifyRun(f.db, f.runId, f).ok).toBe(true);
  });

  it("rolls back the transition and evidence event when verification fails", () => {
    const f = fixture();
    insertAudit(
      f.db,
      "ledger",
      { ledger: 1 },
      {
        runId: f.runId,
        id: "event-ledger",
        txId: null,
        state: "pending",
        observedAt: null,
      },
    );
    f.db
      .prepare("UPDATE service_result SET canonical_json=? WHERE id=?")
      .run(JSON.stringify({ tampered: true }), "result-1");
    expectReason(
      () =>
        transition(
          f.db,
          "audit_event",
          "event-ledger",
          "observed",
          { tx_id: "hcs-tx-2", observed_at: "1760000005.000000000" },
          f,
        ),
      "RESULT_DIGEST_MISMATCH",
    );
    expect(
      f.db
        .prepare("SELECT state FROM audit_event WHERE id=?")
        .get("event-ledger").state,
    ).toBe("pending");
  });
});
