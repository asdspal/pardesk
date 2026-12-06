import {
  assertHex64,
  assertMinorUnit,
  assertNonEmptyString,
  fail,
} from "./canonical.js";
import { verifyRun } from "./verify-run.js";

function row(db, sql, args = []) {
  return db.prepare(sql).get(...args);
}

function validateLedgerValues(db, values) {
  assertNonEmptyString(values.id, "ledger id");
  assertNonEmptyString(values.run_id, "run id");
  assertMinorUnit(values.amount_minor);
  assertNonEmptyString(values.asset, "asset");
  assertNonEmptyString(values.payer, "payer");
  assertNonEmptyString(values.recipient, "recipient");
  assertNonEmptyString(values.source, "source");
  assertHex64(values.evidence_hash, "evidence_hash");
  assertNonEmptyString(values.audit_event_id, "audit_event_id");

  const settlement = values.settlement_id
    ? row(db, "SELECT * FROM settlement WHERE id=? AND run_id=?", [
        values.settlement_id,
        values.run_id,
      ])
    : null;
  if (values.event_type === "revenue") {
    if (!settlement || settlement.status !== "confirmed")
      fail("REVENUE_WITHOUT_CONFIRMED_SETTLEMENT");
    if (
      values.payer !== settlement.payer ||
      values.recipient !== settlement.recipient ||
      values.amount_minor !== settlement.observed_amount_minor ||
      values.asset !== settlement.asset ||
      values.network !== settlement.network
    ) {
      fail("REVENUE_SETTLEMENT_BINDING_MISMATCH");
    }
  }
  if (values.event_type === "refund") {
    if (
      !settlement ||
      !["refund_pending", "refunded"].includes(settlement.status)
    )
      fail("REFUND_WITHOUT_REFUND_STATE");
    if (
      values.payer !== settlement.recipient ||
      values.recipient !== settlement.payer ||
      values.amount_minor !== settlement.refund_amount_minor ||
      values.asset !== settlement.refund_asset ||
      values.network !== settlement.network
    ) {
      fail("REFUND_SETTLEMENT_BINDING_MISMATCH");
    }
  }
  if (values.event_type === "network_fee" && !values.tx_id)
    fail("NETWORK_FEE_WITHOUT_TRANSACTION_EVIDENCE");
  if (values.event_type === "input_cost" && values.tx_id)
    fail("INPUT_COST_MISUSES_TRANSACTION_REGISTRY");
  if (values.event_type === "capital_movement" && values.settlement_id)
    fail("CAPITAL_MOVEMENT_CANNOT_BIND_SETTLEMENT");
}

export function createLedgerEvent(db, values, options = {}) {
  db.exec("BEGIN IMMEDIATE");
  try {
    validateLedgerValues(db, values);
    const columns = Object.keys(values);
    db.prepare(
      `INSERT INTO ledger_event(${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`,
    ).run(...columns.map((column) => values[column]));
    const inserted = row(db, "SELECT * FROM ledger_event WHERE id=?", [
      values.id,
    ]);
    if (inserted.event_type === "network_fee" && inserted.tx_id) {
      db.prepare(
        "INSERT INTO chain_tx(network,tx_id,use_type,owner_id,created_at) VALUES (?,?,?,?,?)",
      ).run(
        inserted.network,
        inserted.tx_id,
        "network_fee",
        inserted.id,
        inserted.created_at,
      );
    }
    verifyRun(db, inserted.run_id, options);
    db.exec("COMMIT");
    return inserted;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
