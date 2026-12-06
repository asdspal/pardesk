import { assertConsensusTimestamp, digest } from "./canonical.js";
import { verifyRun } from "./verify-run.js";

export const STATE_FIELD = Object.freeze({
  quote: "status",
  settlement: "status",
  service_result: "delivery_state",
  defi_action: "status",
  audit_event: "state",
  ledger_event: "liveness",
});

export const ALLOWED_TRANSITIONS = Object.freeze({
  quote: { issued: ["accepted", "rejected", "expired"] },
  settlement: {
    pending: ["confirmed", "failed"],
    confirmed: ["refund_pending"],
    refund_pending: ["refunded", "refund_failed"],
    refund_failed: ["refund_pending"],
  },
  service_result: { pending: ["delivered", "delivery_failed", "refunded"] },
  defi_action: {
    proposed: ["allowed", "rejected", "held"],
    allowed: ["submitted"],
    submitted: ["confirmed", "failed"],
  },
  audit_event: {
    pending: ["observed", "invalid", "stale", "reset"],
    observed: ["stale", "reset"],
  },
  ledger_event: { unverified: ["live"], mocked: ["live"] },
});

function row(db, sql, args = []) {
  return db.prepare(sql).get(...args);
}

function violation(message, reasonCode = "INVALID_STATE_TRANSITION") {
  const error = new Error(message);
  error.name = "TransitionViolation";
  error.reasonCode = reasonCode;
  error.statusCode = 409;
  throw error;
}

function registerTransactions(db, table, changed, previous) {
  const fields = [];
  if (table === "settlement")
    fields.push(
      ["tx_id", "settlement_payment"],
      ["refund_tx_id", "settlement_refund"],
    );
  if (table === "defi_action")
    fields.push(["execution_tx_id", "defi_execution"]);
  for (const [field, useType] of fields) {
    const tx = changed[field];
    const old = previous?.[field];
    if (tx && tx !== old) {
      try {
        db.prepare(
          "INSERT INTO chain_tx(network,tx_id,use_type,owner_id,created_at) VALUES (?,?,?,?,?)",
        ).run(changed.network, tx, useType, changed.id, changed.created_at);
      } catch (error) {
        violation(`transaction replay: ${error.message}`, "TRANSACTION_REPLAY");
      }
    }
  }
}

function prevalidateTransition(table, merged) {
  if (table === "audit_event" && merged.state === "observed") {
    if (!merged.tx_id)
      violation("observed audit event lacks transaction id", "HCS_TX_MISSING");
    assertConsensusTimestamp(merged.observed_at, "audit_event.observed_at");
  }
  if (table !== "settlement") return;
  if (["refund_pending", "refunded"].includes(merged.status)) {
    if (
      !merged.refund_amount_minor ||
      !merged.refund_recipient ||
      !merged.refund_asset ||
      !merged.refund_cap_minor ||
      !merged.refund_reconciliation_json
    ) {
      violation(
        "refund state lacks typed refund terms and reconciliation",
        "REFUND_TERMS_MISSING",
      );
    }
    if (
      BigInt(merged.refund_amount_minor) >
        BigInt(merged.observed_amount_minor) ||
      BigInt(merged.refund_amount_minor) > BigInt(merged.refund_cap_minor)
    ) {
      violation(
        "refund amount exceeds settlement amount or configured cap",
        "REFUND_AMOUNT_EXCEEDS_BOUND",
      );
    }
  }
  if (merged.status === "refunded" && !merged.refund_tx_id) {
    violation(
      "refunded settlement lacks refund transaction",
      "REFUND_TX_MISSING",
    );
  }
  if (merged.status === "refund_failed") {
    if (!merged.refund_error)
      violation(
        "refund_failed settlement lacks refund_error",
        "REFUND_ERROR_MISSING",
      );
    if (merged.refund_tx_id)
      violation(
        "refund_failed settlement must not retain a refund transaction id",
        "REFUND_FAILED_TX_FORBIDDEN",
      );
  }
}

function insertEvidenceTransitionEvent(db, current, recordId, newState) {
  const last = row(
    db,
    "SELECT event_hash, sequence_number FROM audit_event WHERE run_id=? ORDER BY sequence_number DESC LIMIT 1",
    [current.run_id],
  );
  const payload = {
    changed_event_id: recordId,
    from: current.state,
    to: newState,
  };
  const payloadDigest = digest(payload);
  const sequence = (last?.sequence_number ?? -1) + 1;
  const prevHash = last?.event_hash ?? null;
  const preimage = {
    version: 1,
    run_id: current.run_id,
    sequence,
    event_type: "evidence_state_changed",
    prev_hash: prevHash,
    payload_digest: payloadDigest,
  };
  db.prepare(
    `INSERT INTO audit_event(id,run_id,envelope_version,event_type,event_hash,topic_id,sequence_number,prev_hash,payload_json,payload_digest,subject_digest,state)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    `transition-${recordId}-${sequence}`,
    current.run_id,
    1,
    "evidence_state_changed",
    digest(preimage),
    current.topic_id,
    sequence,
    prevHash,
    JSON.stringify(payload),
    payloadDigest,
    digest({ event_id: recordId }),
    "pending",
  );
}

export function transition(
  db,
  table,
  recordId,
  newState,
  updates = {},
  options = {},
) {
  if (!(table in STATE_FIELD))
    violation(
      "state transitions are not supported for this table",
      "UNSUPPORTED_STATE_TABLE",
    );
  const field = STATE_FIELD[table];
  const runId = options.runId;
  const current = runId
    ? row(db, `SELECT * FROM ${table} WHERE id=? AND run_id=?`, [
        recordId,
        runId,
      ])
    : row(db, `SELECT * FROM ${table} WHERE id=?`, [recordId]);
  if (!current) violation("unknown state resource", "UNKNOWN_STATE_RESOURCE");
  const allowed = ALLOWED_TRANSITIONS[table]?.[current[field]] || [];
  if (!allowed.includes(newState))
    violation(
      `illegal ${table} transition ${current[field]} -> ${newState}`,
      "ILLEGAL_STATE_TRANSITION",
    );
  const next = { ...updates, [field]: newState };
  if (Object.keys(next).some((column) => !(column in current)))
    violation("unknown transition column", "UNKNOWN_TRANSITION_COLUMN");

  const merged = { ...current, ...next };
  prevalidateTransition(table, merged);

  db.exec("BEGIN IMMEDIATE");
  try {
    const assignments = Object.keys(next)
      .map((column) => `${column}=?`)
      .join(", ");
    db.prepare(`UPDATE ${table} SET ${assignments} WHERE id=?`).run(
      ...Object.values(next),
      recordId,
    );
    const changed = row(db, `SELECT * FROM ${table} WHERE id=?`, [recordId]);
    registerTransactions(db, table, changed, current);
    if (
      table === "audit_event" &&
      ["invalid", "stale", "reset"].includes(newState)
    ) {
      insertEvidenceTransitionEvent(db, current, recordId, newState);
    }
    verifyRun(db, changed.run_id, options);
    db.exec("COMMIT");
    return changed;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
