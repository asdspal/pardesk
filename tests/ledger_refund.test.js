import { describe, expect, it } from "vitest";
import { createLedgerEvent } from "../src/domain/ledger.js";
import { transition } from "../src/domain/transition.js";
import { digest } from "../src/domain/canonical.js";
import {
  createValidCommerceFixture,
  expectReason,
  insertAudit,
} from "./helpers/domain-fixture.js";

function ledgerBase(f, id, eventType, overrides = {}) {
  const evidenceHash = digest({ evidence: id });
  insertAudit(
    f.db,
    "ledger",
    { ledger: id },
    {
      runId: f.runId,
      id: `audit-${id}`,
      txId: `hcs-${id}`,
      subjectDigest: evidenceHash,
    },
  );
  return {
    id,
    run_id: f.runId,
    event_type: eventType,
    amount_minor: "1000000",
    asset: "USDC",
    network: "hedera_testnet",
    source: "fixture",
    payer: f.buyer,
    recipient: f.seller,
    tx_id: "settlement-tx-1",
    settlement_id: "settlement-1",
    evidence_hash: evidenceHash,
    audit_event_id: `audit-${id}`,
    liveness: "live",
    created_at: "1760000010.000000000",
    ...overrides,
  };
}

describe("ledger event classification and transaction evidence", () => {
  it("creates a settlement-bound revenue event transactionally", () => {
    const f = createValidCommerceFixture();
    const event = createLedgerEvent(
      f.db,
      ledgerBase(f, "ledger-revenue", "revenue"),
      f,
    );
    expect(event.event_type).toBe("revenue");
  });

  it("rejects revenue not bound to settlement economics", () => {
    const f = createValidCommerceFixture();
    expectReason(
      () =>
        createLedgerEvent(
          f.db,
          ledgerBase(f, "ledger-revenue", "revenue", {
            amount_minor: "999999",
          }),
          f,
        ),
      "REVENUE_SETTLEMENT_BINDING_MISMATCH",
    );
    expect(
      f.db
        .prepare(
          "SELECT COUNT(*) count FROM ledger_event WHERE id='ledger-revenue'",
        )
        .get().count,
    ).toBe(0);
  });

  it("requires transaction evidence for network fees", () => {
    const f = createValidCommerceFixture();
    expectReason(
      () =>
        createLedgerEvent(
          f.db,
          ledgerBase(f, "fee", "network_fee", {
            tx_id: null,
            settlement_id: null,
            amount_minor: "10",
          }),
          f,
        ),
      "NETWORK_FEE_WITHOUT_TRANSACTION_EVIDENCE",
    );
  });

  it("creates input cost without misusing the transaction registry", () => {
    const f = createValidCommerceFixture();
    const event = createLedgerEvent(
      f.db,
      ledgerBase(f, "input-cost", "input_cost", {
        tx_id: null,
        settlement_id: null,
        amount_minor: "25",
        source: "fixture:openai-invoice",
        liveness: "unverified",
      }),
      f,
    );
    expect(event.liveness).toBe("unverified");
    expectReason(
      () =>
        createLedgerEvent(
          f.db,
          ledgerBase(f, "bad-input-cost", "input_cost", {
            tx_id: "settlement-tx-1",
            settlement_id: null,
          }),
          f,
        ),
      "INPUT_COST_MISUSES_TRANSACTION_REGISTRY",
    );
  });

  it("keeps faucet/operator transfers as non-profit capital movement", () => {
    const f = createValidCommerceFixture();
    const event = createLedgerEvent(
      f.db,
      ledgerBase(f, "capital", "capital_movement", {
        tx_id: null,
        settlement_id: null,
        source: "hedera_faucet",
        payer: "faucet",
        recipient: "0.0.operator",
        liveness: "unverified",
      }),
      f,
    );
    expect(event.event_type).toBe("capital_movement");
    expectReason(
      () =>
        createLedgerEvent(
          f.db,
          ledgerBase(f, "bad-capital", "capital_movement", { tx_id: null }),
          f,
        ),
      "CAPITAL_MOVEMENT_CANNOT_BIND_SETTLEMENT",
    );
  });
});

describe("refund lifecycle bounds and reconciliation", () => {
  function refundUpdates(overrides = {}) {
    return {
      refund_amount_minor: "500000",
      refund_recipient: "0.0.1001",
      refund_asset: "USDC",
      refund_cap_minor: "500000",
      refund_reconciliation_json: JSON.stringify({
        consensus_timestamp: "1760000011.000000000",
        reason: "delivery_failed",
      }),
      ...overrides,
    };
  }

  it("commits valid refund pending and refunded transitions with transaction registration", () => {
    const f = createValidCommerceFixture({
      resultDeliveryState: "delivery_failed",
    });
    transition(
      f.db,
      "settlement",
      "settlement-1",
      "refund_pending",
      refundUpdates(),
      f,
    );
    const refunded = transition(
      f.db,
      "settlement",
      "settlement-1",
      "refunded",
      { refund_tx_id: "refund-tx-1" },
      f,
    );
    expect(refunded.status).toBe("refunded");
    expect(
      f.db
        .prepare("SELECT use_type FROM chain_tx WHERE tx_id='refund-tx-1'")
        .get().use_type,
    ).toBe("settlement_refund");
  });

  it("rejects refund amounts above the original payment and cap", () => {
    const f = createValidCommerceFixture({
      resultDeliveryState: "delivery_failed",
    });
    expectReason(
      () =>
        transition(
          f.db,
          "settlement",
          "settlement-1",
          "refund_pending",
          refundUpdates({
            refund_amount_minor: "1000001",
            refund_cap_minor: "2000000",
          }),
          f,
        ),
      "REFUND_AMOUNT_EXCEEDS_BOUND",
    );
    expect(
      f.db
        .prepare("SELECT status FROM settlement WHERE id=?")
        .get("settlement-1").status,
    ).toBe("confirmed");
    const g = createValidCommerceFixture({
      resultDeliveryState: "delivery_failed",
    });
    expectReason(
      () =>
        transition(
          g.db,
          "settlement",
          "settlement-1",
          "refund_pending",
          refundUpdates({ refund_cap_minor: "499999" }),
          g,
        ),
      "REFUND_AMOUNT_EXCEEDS_BOUND",
    );
  });

  it("requires refund_failed error evidence and forbids a refund transaction id", () => {
    const f = createValidCommerceFixture({
      resultDeliveryState: "delivery_failed",
    });
    transition(
      f.db,
      "settlement",
      "settlement-1",
      "refund_pending",
      refundUpdates(),
      f,
    );
    expectReason(
      () =>
        transition(f.db, "settlement", "settlement-1", "refund_failed", {}, f),
      "REFUND_ERROR_MISSING",
    );
    expectReason(
      () =>
        transition(
          f.db,
          "settlement",
          "settlement-1",
          "refund_failed",
          { refund_error: "network timeout", refund_tx_id: "bad-refund-tx" },
          f,
        ),
      "REFUND_FAILED_TX_FORBIDDEN",
    );
  });

  it("rejects replay of the payment transaction as a refund transaction", () => {
    const f = createValidCommerceFixture({
      resultDeliveryState: "delivery_failed",
    });
    transition(
      f.db,
      "settlement",
      "settlement-1",
      "refund_pending",
      refundUpdates(),
      f,
    );
    expectReason(
      () =>
        transition(
          f.db,
          "settlement",
          "settlement-1",
          "refunded",
          { refund_tx_id: "settlement-tx-1" },
          f,
        ),
      "TRANSACTION_REPLAY",
    );
    expect(
      f.db
        .prepare("SELECT status FROM settlement WHERE id=?")
        .get("settlement-1").status,
    ).toBe("refund_pending");
  });
});
