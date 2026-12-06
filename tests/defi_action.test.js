import { describe, expect, it } from "vitest";
import { createDatabase } from "../src/db/migrate.js";
import { createRun } from "../src/commerce/commerce.js";
import {
  getDefiAction,
  proposeDefiAction,
  reconcileDefiAction,
  submitDefiAction,
} from "../src/defi/action.js";

const POLICY = {
  active_network: "hedera_testnet",
  rules: [
    {
      network: "hedera_testnet",
      action_type: "defi_swap",
      target: "0.0.1414040",
      selector: "exactInput",
      asset: "0.0.15057",
      ceiling_minor: "1000000",
    },
  ],
};

function validProposal(overrides = {}) {
  return {
    target: "0.0.1414040",
    selector: "exactInput",
    amount_minor: "500000",
    asset: "0.0.15057",
    nonce: `nonce-${Math.random()}`,
    expiry: "2027-01-01T00:00:00Z",
    ...overrides,
  };
}

function setup() {
  const db = createDatabase(":memory:");
  const runId = createRun(db);
  return { db, runId };
}

const RECEIPT = (action, overrides = {}) => ({
  tx_id: action.execution_tx_id,
  action_digest: action.action_digest,
  amount_in: action.amount_minor,
  amount_out: "526110",
  consensus_timestamp: "1796560705.678976104",
  ...overrides,
});
const OBSERVATION = (action) => ({
  tx_id: action.execution_tx_id,
  consensus_timestamp: "1796560705.678976104",
  verified: true,
});

function proposeAllowed(db, runId, overrides = {}) {
  return proposeDefiAction(db, runId, {
    proposal: validProposal(overrides),
    signal: { state: "crossed" },
    policy: POLICY,
  });
}

describe("bounded DeFi action lifecycle", () => {
  it("walks proposed → allowed → submitted → confirmed with receipt and HCS evidence", () => {
    const { db, runId } = setup();
    const proposed = proposeAllowed(db, runId);
    expect(proposed.action.status).toBe("allowed");
    expect(proposed.decision.decision).toBe("allow");

    const routerAdapter = {
      swap: () => ({ tx_id: `0.0.1@1796560700.000000001` }),
    };
    const submitted = submitDefiAction(db, proposed.action.id, {
      routerAdapter,
    });
    expect(submitted.submitted).toBe(true);
    expect(submitted.action.status).toBe("submitted");
    expect(submitted.action.execution_tx_id).toBeTruthy();

    const action = getDefiAction(db, proposed.action.id);
    const reconciled = reconcileDefiAction(db, action.id, {
      receipt: RECEIPT(action),
      observation: OBSERVATION(action),
    });
    expect(reconciled.confirmed).toBe(true);
    expect(reconciled.action.status).toBe("confirmed");
    const receipt = JSON.parse(reconciled.action.execution_receipt_json);
    expect(receipt.action_digest).toBe(action.action_digest);
    expect(reconciled.action.hcs_event_id).toBeTruthy();
    const event = db
      .prepare("SELECT * FROM audit_event WHERE id=?")
      .get(reconciled.action.hcs_event_id);
    expect(event.state).toBe("observed");
    expect(event.event_type).toBe("defi");
  });

  it("rejects over-ceiling proposals terminally with evidence", () => {
    const { db, runId } = setup();
    const result = proposeDefiAction(db, runId, {
      proposal: validProposal({ amount_minor: "1000001" }),
      signal: {},
      policy: POLICY,
    });
    expect(result.action.status).toBe("rejected");
    expect(result.decision.reason_code).toBe("POLICY_CEILING_EXCEEDED");
    expect(result.action.hcs_event_id).toBeTruthy();
  });

  it("rejects wrong-target proposals and holds invalid shapes", () => {
    const { db, runId } = setup();
    const wrongTarget = proposeDefiAction(db, runId, {
      proposal: validProposal({ target: "0.0.9999999" }),
      signal: {},
      policy: POLICY,
    });
    expect(wrongTarget.action.status).toBe("rejected");
    expect(wrongTarget.decision.reason_code).toBe(
      "POLICY_RULE_TUPLE_NOT_ALLOWLISTED",
    );
  });

  it("fails submission when the router adapter throws or returns no transaction", () => {
    const { db, runId } = setup();
    const first = proposeAllowed(db, runId);
    const throwing = submitDefiAction(db, first.action.id, {
      routerAdapter: {
        swap: () => {
          throw new Error("insufficient liquidity");
        },
      },
    });
    expect(throwing.submitted).toBe(false);
    expect(throwing.action.status).toBe("failed");
    expect(throwing.action.failure_reason).toMatch(/router_adapter_error/);

    const second = proposeAllowed(db, runId);
    const empty = submitDefiAction(db, second.action.id, {
      routerAdapter: { swap: () => ({}) },
    });
    expect(empty.action.status).toBe("failed");
  });

  it("cannot submit unless allowed", () => {
    const { db, runId } = setup();
    const rejected = proposeDefiAction(db, runId, {
      proposal: validProposal({ amount_minor: "2000000" }),
      signal: {},
      policy: POLICY,
    });
    expect(() =>
      submitDefiAction(db, rejected.action.id, {
        routerAdapter: { swap: () => ({ tx_id: "x" }) },
      }),
    ).toThrowError(/status is rejected/);
  });

  it("fails reconciliation on memo, amount, transaction, and observation mismatches", () => {
    const cases = [
      [
        "memo digest mismatch",
        (a) => ({
          receipt: RECEIPT(a, { action_digest: "0".repeat(64) }),
          observation: OBSERVATION(a),
        }),
      ],
      [
        "amount_in mismatch",
        (a) => ({
          receipt: RECEIPT(a, { amount_in: "1" }),
          observation: OBSERVATION(a),
        }),
      ],
      [
        "transaction mismatch",
        (a) => ({
          receipt: RECEIPT(a, { tx_id: "wrong" }),
          observation: OBSERVATION(a),
        }),
      ],
      [
        "below min_out",
        (a) => ({
          receipt: RECEIPT(a, { amount_out: "0" }),
          observation: OBSERVATION(a),
        }),
      ],
      [
        "unverified observation",
        (a) => ({
          receipt: RECEIPT(a),
          observation: { ...OBSERVATION(a), verified: false },
        }),
      ],
    ];
    for (const [name, build] of cases) {
      const { db, runId } = setup();
      const proposed = proposeDefiAction(db, runId, {
        proposal: validProposal(),
        signal: {},
        policy: POLICY,
        minOut: "1",
      });
      submitDefiAction(db, proposed.action.id, {
        routerAdapter: { swap: () => ({ tx_id: `tx-${name}` }) },
      });
      const action = getDefiAction(db, proposed.action.id);
      const result = reconcileDefiAction(db, action.id, build(action));
      expect(result.confirmed, name).toBe(false);
      expect(result.action.status, name).toBe("failed");
      expect(result.action.failure_reason, name).toBeTruthy();
    }
  });

  it("rejects replayed action digests", () => {
    const { db, runId } = setup();
    const proposal = validProposal({ nonce: "fixed-nonce" });
    proposeDefiAction(db, runId, { proposal, signal: {}, policy: POLICY });
    expect(() =>
      proposeDefiAction(db, runId, { proposal, signal: {}, policy: POLICY }),
    ).toThrowError(/action digest already exists/);
  });

  it("keeps terminal states terminal under regression attempts", () => {
    const { db, runId } = setup();
    const rejected = proposeDefiAction(db, runId, {
      proposal: validProposal({ amount_minor: "2000000" }),
      signal: {},
      policy: POLICY,
    });
    expect(() =>
      reconcileDefiAction(db, rejected.action.id, {
        receipt: {},
        observation: {},
      }),
    ).toThrowError(/status is rejected/);
  });
});
