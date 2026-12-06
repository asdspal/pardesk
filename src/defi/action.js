import {
  actionDigest,
  assertMinorUnit,
  digest,
  fail,
} from "../domain/canonical.js";
import { transition } from "../domain/transition.js";
import { decideProposal } from "../ai/policy-eval.js";

const HEDERA = "hedera_testnet";
const CONSENSUS = "1796560705.000000000";

function iso() {
  return new Date().toISOString();
}
function row(db, sql, args = []) {
  return db.prepare(sql).get(...args);
}
function insert(db, table, values) {
  const keys = Object.keys(values);
  db.prepare(
    `INSERT INTO ${table}(${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`,
  ).run(...keys.map((k) => values[k]));
}
function id(prefix, value) {
  return `${prefix}-${digest(value).slice(0, 24)}`;
}

function appendDefiEvent(db, runId, actionHash, payload, options) {
  const last = row(
    db,
    "SELECT event_hash,sequence_number FROM audit_event WHERE run_id=? ORDER BY sequence_number DESC LIMIT 1",
    [runId],
  );
  const sequence = (last?.sequence_number ?? -1) + 1;
  const prevHash = last?.event_hash ?? null;
  const payloadDigest = digest(payload);
  const preimage = {
    version: 1,
    run_id: runId,
    sequence,
    event_type: "defi",
    prev_hash: prevHash,
    payload_digest: payloadDigest,
  };
  const event = {
    id: options.eventId || id("audit", { runId, sequence, payloadDigest }),
    run_id: runId,
    envelope_version: 1,
    event_type: "defi",
    event_hash: digest(preimage),
    topic_id: options.topicId || "fixture-hcs-topic",
    sequence_number: sequence,
    prev_hash: prevHash,
    tx_id: options.txId || null,
    payload_json: JSON.stringify(payload),
    payload_digest: payloadDigest,
    subject_digest: actionHash,
    observed_at: options.observedAt || CONSENSUS,
    state: "observed",
  };
  insert(db, "audit_event", event);
  return event;
}

export function proposeDefiAction(db, runId, input, options = {}) {
  const proposal = input.proposal;
  for (const key of [
    "target",
    "selector",
    "amount_minor",
    "asset",
    "nonce",
    "expiry",
  ]) {
    if (!proposal?.[key])
      fail("EMPTY_REQUIRED_FIELD", `proposal.${key} is required`);
  }
  assertMinorUnit(proposal.amount_minor, "proposal.amount_minor");
  const actionHash = actionDigest({
    network: HEDERA,
    action_type: "defi_swap",
    target: proposal.target,
    selector: proposal.selector,
    asset: proposal.asset,
    amount_minor: proposal.amount_minor,
    nonce: proposal.nonce,
    expiry: proposal.expiry,
  });
  if (
    row(db, "SELECT id FROM defi_action WHERE action_digest=?", [actionHash])
  ) {
    fail("DEFI_ACTION_REPLAY", "action digest already exists");
  }
  const decisionResult = decideProposal(
    { action_type: "defi_swap", ...proposal },
    input.policy,
  );
  const policyId = id("policy", { actionHash });
  insert(db, "policy_decision", {
    id: policyId,
    run_id: runId,
    action_digest: actionHash,
    action_type: "defi_swap",
    network: HEDERA,
    target: proposal.target,
    action_selector: proposal.selector,
    amount_minor: proposal.amount_minor,
    asset: proposal.asset,
    ceiling_minor:
      input.policy.rules.find(
        (rule) =>
          rule.target === proposal.target &&
          rule.selector === proposal.selector &&
          rule.asset === proposal.asset,
      )?.ceiling_minor || "0",
    nonce: proposal.nonce,
    expires_at: proposal.expiry,
    decision:
      decisionResult.decision === "allow" ? "allow" : decisionResult.decision,
    reason_code: decisionResult.reason_code,
    config_hash: input.configHash || digest({ policy: "fixture" }),
    created_at: iso(),
    hcs_event_id: null,
  });
  const actionId = id("defi", { actionHash });
  insert(db, "defi_action", {
    id: actionId,
    run_id: runId,
    action_digest: actionHash,
    action_type: "defi_swap",
    action_selector: proposal.selector,
    amount_minor: proposal.amount_minor,
    min_out: input.minOut || "1",
    asset: proposal.asset,
    signal_json: JSON.stringify(input.signal || {}),
    proposal_json: JSON.stringify(proposal),
    venue: "saucerswap_v2",
    network: HEDERA,
    target: proposal.target,
    policy_decision_id: policyId,
    execution_tx_id: null,
    execution_receipt_json: null,
    execution_observation_json: null,
    executed_amount_in: null,
    executed_amount_out: null,
    failure_reason: null,
    hcs_event_id: null,
    decision: decisionResult.decision,
    status: "proposed",
    created_at: iso(),
  });
  if (decisionResult.decision === "allow") {
    const changed = transition(
      db,
      "defi_action",
      actionId,
      "allowed",
      {},
      options,
    );
    return {
      action: changed,
      decision: decisionResult,
      action_digest: actionHash,
    };
  }
  const terminal = decisionResult.decision === "reject" ? "rejected" : "held";
  const event = appendDefiEvent(
    db,
    runId,
    actionHash,
    {
      action_digest: actionHash,
      decision: decisionResult.decision,
      reason_code: decisionResult.reason_code,
    },
    { txId: options.hcsTxId || `fixture-hcs-defi-${actionHash.slice(0, 16)}` },
  );
  const changed = transition(
    db,
    "defi_action",
    actionId,
    terminal,
    { hcs_event_id: event.id },
    options,
  );
  return {
    action: changed,
    decision: decisionResult,
    action_digest: actionHash,
  };
}

export function submitDefiAction(db, actionId, options = {}) {
  const action = row(db, "SELECT * FROM defi_action WHERE id=?", [actionId]);
  if (!action) fail("DEFI_ACTION_NOT_FOUND");
  if (action.status !== "allowed")
    fail("DEFI_ACTION_NOT_ALLOWED", `status is ${action.status}`);
  const adapter = options.routerAdapter;
  if (!adapter?.swap) fail("DEFI_ROUTER_ADAPTER_MISSING");
  const memo = options.memo || action.action_digest;
  let submission;
  try {
    submission = adapter.swap({
      target: action.target,
      selector: action.action_selector,
      amount_in: action.amount_minor,
      min_out: action.min_out,
      asset: action.asset,
      memo,
    });
  } catch (error) {
    transition(db, "defi_action", actionId, "submitted", {}, options);
    const failed = transition(
      db,
      "defi_action",
      actionId,
      "failed",
      {
        failure_reason: `router_adapter_error: ${error.message}`.slice(0, 200),
      },
      options,
    );
    return { action: failed, submitted: false, error: error.message };
  }
  if (!submission?.tx_id) {
    transition(db, "defi_action", actionId, "submitted", {}, options);
    const failed = transition(
      db,
      "defi_action",
      actionId,
      "failed",
      { failure_reason: "router adapter returned no transaction id" },
      options,
    );
    return { action: failed, submitted: false, error: "no transaction id" };
  }
  const changed = transition(
    db,
    "defi_action",
    actionId,
    "submitted",
    {
      execution_tx_id: submission.tx_id,
    },
    options,
  );
  return { action: changed, submitted: true, tx_id: submission.tx_id };
}

export function reconcileDefiAction(db, actionId, input, options = {}) {
  const action = row(db, "SELECT * FROM defi_action WHERE id=?", [actionId]);
  if (!action) fail("DEFI_ACTION_NOT_FOUND");
  if (action.status !== "submitted")
    fail("DEFI_ACTION_NOT_SUBMITTED", `status is ${action.status}`);
  const failWith = (reason) => {
    const failed = transition(
      db,
      "defi_action",
      actionId,
      "failed",
      { failure_reason: reason.slice(0, 200) },
      options,
    );
    return { action: failed, confirmed: false, reason };
  };
  const receipt = input.receipt;
  const observation = input.observation;
  if (!receipt || !observation)
    return failWith("receipt or observation missing");
  if (receipt.tx_id !== action.execution_tx_id)
    return failWith("receipt transaction mismatch");
  if (receipt.action_digest !== action.action_digest)
    return failWith("receipt memo digest mismatch");
  if (receipt.amount_in !== action.amount_minor)
    return failWith("receipt amount_in mismatch");
  if (!/^[0-9]+$/.test(String(receipt.amount_out || "")))
    return failWith("receipt amount_out invalid");
  if (BigInt(receipt.amount_out) < BigInt(action.min_out))
    return failWith("receipt amount_out below min_out");
  if (!observation.verified || observation.tx_id !== action.execution_tx_id)
    return failWith("mirror observation not verified");
  const event = appendDefiEvent(
    db,
    action.run_id,
    action.action_digest,
    {
      action_digest: action.action_digest,
      decision: "confirmed",
      tx_id: action.execution_tx_id,
    },
    {
      txId:
        options.hcsTxId ||
        `fixture-hcs-defi-confirm-${action.action_digest.slice(0, 12)}`,
    },
  );
  const confirmed = transition(
    db,
    "defi_action",
    actionId,
    "confirmed",
    {
      execution_receipt_json: JSON.stringify({
        action_digest: receipt.action_digest,
        amount_in: receipt.amount_in,
        amount_out: String(receipt.amount_out),
        consensus_timestamp: receipt.consensus_timestamp,
        tx_id: receipt.tx_id,
      }),
      execution_observation_json: JSON.stringify({
        consensus_timestamp:
          observation.consensus_timestamp || receipt.consensus_timestamp,
        tx_id: observation.tx_id,
        verified: true,
      }),
      executed_amount_in: receipt.amount_in,
      executed_amount_out: String(receipt.amount_out),
      hcs_event_id: event.id,
    },
    options,
  );
  return { action: confirmed, confirmed: true };
}

export function getDefiAction(db, actionId) {
  return row(db, "SELECT * FROM defi_action WHERE id=?", [actionId]);
}
