import { randomUUID } from "node:crypto";
import {
  digest,
  actionDigest,
  assertMinorUnit,
  fail,
} from "../domain/canonical.js";
import { transition } from "../domain/transition.js";
import { verifyRun } from "../domain/verify-run.js";
import { createLedgerEvent } from "../domain/ledger.js";

const HEDERA = "hedera_testnet";
const TOPIC = "fixture-hcs-topic";
const CONSENSUS = "1796560705.000000000";

function iso() {
  return new Date().toISOString();
}
function row(db, sql, args = []) {
  return db.prepare(sql).get(...args);
}
function all(db, sql, args = []) {
  return db.prepare(sql).all(...args);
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

export function createRun(db, runId = `run-${randomUUID()}`) {
  insert(db, "demo_run", {
    id: runId,
    environment: "integration",
    reset_marker: digest({ runId }).slice(0, 16),
    live_mock_map_json: JSON.stringify({ commerce: "fixture" }),
    created_at: iso(),
  });
  return runId;
}

export function appendAuditEvent(db, runId, eventType, payload, options = {}) {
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
    event_type: eventType,
    prev_hash: prevHash,
    payload_digest: payloadDigest,
  };
  const event = {
    id:
      options.id || id("audit", { runId, sequence, eventType, payloadDigest }),
    run_id: runId,
    envelope_version: 1,
    event_type: eventType,
    event_hash: digest(preimage),
    topic_id: options.topicId || TOPIC,
    sequence_number: sequence,
    prev_hash: prevHash,
    tx_id: options.txId || null,
    payload_json: JSON.stringify(payload),
    payload_digest: payloadDigest,
    subject_digest: options.subjectDigest || null,
    observed_at:
      (options.state || "observed") === "observed"
        ? options.observedAt || CONSENSUS
        : null,
    state: options.state || "observed",
  };
  insert(db, "audit_event", event);
  return event;
}

export function createServiceRequestAndQuote(db, input, options) {
  for (const key of [
    "buyer_id",
    "token_in",
    "token_out",
    "requested_at",
    "nonce",
    "expires_at",
  ]) {
    if (!input[key]) fail("EMPTY_REQUIRED_FIELD", `${key} is required`);
  }
  assertMinorUnit(input.trade_size_minor, "trade_size_minor");
  if (input.token_in === input.token_out) fail("TOKEN_PAIR_INVALID");
  if (
    row(db, "SELECT nonce FROM request_nonce WHERE principal=? AND nonce=?", [
      input.buyer_id,
      input.nonce,
    ])
  )
    fail("NONCE_REPLAY");
  const runId = options.runId || createRun(db);
  const requestDigest = digest({
    buyer_id: input.buyer_id,
    token_in: input.token_in,
    token_out: input.token_out,
    trade_size_minor: input.trade_size_minor,
    requested_at: input.requested_at,
    nonce: input.nonce,
    expires_at: input.expires_at,
  });
  const requestId = id("request", requestDigest);
  const quoteId = id("quote", { requestDigest, seller: options.sellerAccount });
  const terms = {
    network: HEDERA,
    quote_id: quoteId,
    nonce: input.nonce,
    expiry: input.expires_at,
    asset: options.asset || "0.0.15057",
    amount_minor: options.amountMinor || input.trade_size_minor,
    target: options.target || "0.0.1414040",
    buyer_id: input.buyer_id,
    seller_account: options.sellerAccount,
  };
  assertMinorUnit(terms.amount_minor);
  const termsDigest = digest(terms);
  const signature = options.sign(termsDigest);
  insert(db, "service_request", {
    id: requestId,
    run_id: runId,
    buyer_id: input.buyer_id,
    token_in: input.token_in,
    token_out: input.token_out,
    trade_size_minor: input.trade_size_minor,
    private_request_json: null,
    requested_at: input.requested_at,
    request_digest: requestDigest,
    status: "quoted",
    created_at: iso(),
  });
  insert(db, "request_nonce", {
    principal: input.buyer_id,
    nonce: input.nonce,
    expires_at: input.expires_at,
    created_at: iso(),
  });
  insert(db, "quote", {
    id: quoteId,
    run_id: runId,
    request_id: requestId,
    buyer_id: input.buyer_id,
    seller_id: options.sellerAccount,
    network: HEDERA,
    target: terms.target,
    terms_json: JSON.stringify(terms),
    terms_digest: termsDigest,
    witness_digest: null,
    signer: options.signerAccount,
    signature_algorithm: "ED25519",
    signature,
    acceptance_proof: null,
    amount_minor: terms.amount_minor,
    asset: terms.asset,
    nonce: input.nonce,
    expires_at: input.expires_at,
    accepted_at: null,
    rejected_at: null,
    reject_reason: null,
    status: "issued",
    created_at: iso(),
  });
  verifyRun(db, runId, options);
  return {
    run_id: runId,
    request_id: requestId,
    quote_id: quoteId,
    terms,
    terms_digest: termsDigest,
    signature,
  };
}

export function getQuote(db, quoteId) {
  return row(db, "SELECT * FROM quote WHERE id=?", [quoteId]);
}
export function lookupQuote(db, requestId, buyerId) {
  return row(db, "SELECT * FROM quote WHERE request_id=? AND buyer_id=?", [
    requestId,
    buyerId,
  ]);
}

function quoteAction(quote) {
  return actionDigest({
    network: quote.network,
    action_type: "service_settlement",
    target: quote.target,
    selector: "x402_settlement",
    asset: quote.asset,
    amount_minor: quote.amount_minor,
    nonce: quote.nonce,
    expiry: quote.expires_at,
  });
}

export function acceptQuote(db, quoteId, input, options) {
  const quote = getQuote(db, quoteId);
  if (!quote) fail("QUOTE_NOT_FOUND");
  if (input.terms_digest !== quote.terms_digest)
    fail("QUOTE_TERMS_DIGEST_MISMATCH");
  if (input.nonce !== quote.nonce || input.expires_at !== quote.expires_at)
    fail("QUOTE_ACCEPTANCE_BINDING_MISMATCH");
  const request = row(
    db,
    "SELECT * FROM service_request WHERE id=? AND run_id=?",
    [quote.request_id, quote.run_id],
  );
  const acceptanceProof = digest({
    buyer_id: quote.buyer_id,
    request_digest: request.request_digest,
    terms_digest: quote.terms_digest,
  });
  const witnessDigest = digest({
    terms_digest: quote.terms_digest,
    signer: quote.signer,
    signature: quote.signature,
  });
  const accepted = transition(
    db,
    "quote",
    quoteId,
    "accepted",
    {
      acceptance_proof: acceptanceProof,
      witness_digest: witnessDigest,
      accepted_at: iso(),
    },
    options,
  );
  const action = quoteAction(quote);
  const policyId = id("policy", { action });
  insert(db, "policy_decision", {
    id: policyId,
    run_id: quote.run_id,
    action_digest: action,
    action_type: "service_settlement",
    network: HEDERA,
    target: quote.target,
    action_selector: "x402_settlement",
    amount_minor: quote.amount_minor,
    asset: quote.asset,
    ceiling_minor: options.ceilingMinor || quote.amount_minor,
    nonce: quote.nonce,
    expires_at: quote.expires_at,
    decision: "allow",
    reason_code: "within_ceiling",
    config_hash: options.policyConfigHash || digest({ policy: "fixture" }),
    created_at: iso(),
    hcs_event_id: null,
  });
  const settlementId = id("settlement", { action });
  insert(db, "settlement", {
    id: settlementId,
    run_id: quote.run_id,
    quote_id: quote.id,
    policy_decision_id: policyId,
    action_digest: action,
    witness_digest: witnessDigest,
    idempotency_key: digest({ settlement: action }),
    network: HEDERA,
    tx_id: null,
    status: "pending",
    payer: quote.buyer_id,
    recipient: quote.seller_id,
    asset: quote.asset,
    observed_amount_minor: quote.amount_minor,
    receipt_json: null,
    refund_tx_id: null,
    refund_amount_minor: null,
    refund_recipient: null,
    refund_asset: null,
    refund_cap_minor: null,
    refund_error: null,
    refund_reconciliation_json: null,
    created_at: iso(),
  });
  db.prepare("UPDATE service_request SET status='accepted' WHERE id=?").run(
    quote.request_id,
  );
  verifyRun(db, quote.run_id, options);
  return {
    quote: accepted,
    policy_decision_id: policyId,
    action_digest: action,
    settlement_id: settlementId,
    witness_digest: witnessDigest,
  };
}

export function rejectQuote(db, quoteId, input, options) {
  const quote = getQuote(db, quoteId);
  if (!quote) fail("QUOTE_NOT_FOUND");
  if (input.terms_digest !== quote.terms_digest)
    fail("QUOTE_TERMS_DIGEST_MISMATCH");
  if (!input.reject_reason) fail("QUOTE_REJECT_REASON_MISSING");
  return transition(
    db,
    "quote",
    quoteId,
    "rejected",
    { rejected_at: iso(), reject_reason: input.reject_reason },
    options,
  );
}

export function confirmFixtureSettlement(db, settlementId, options) {
  const settlement = row(db, "SELECT * FROM settlement WHERE id=?", [
    settlementId,
  ]);
  if (!settlement) fail("SETTLEMENT_NOT_FOUND");
  const txId = options.txId || `fixture-payment-${settlement.id}`;
  const receipt = {
    tx_id: txId,
    payer: settlement.payer,
    recipient: settlement.recipient,
    asset: settlement.asset,
    amount_minor: settlement.observed_amount_minor,
    network: settlement.network,
    consensus_timestamp: options.consensusTimestamp || CONSENSUS,
  };
  const changed = transition(
    db,
    "settlement",
    settlementId,
    "confirmed",
    { tx_id: txId, receipt_json: JSON.stringify(receipt) },
    options,
  );
  db.prepare(
    "UPDATE service_request SET status='settled' WHERE id=(SELECT request_id FROM quote WHERE id=? AND run_id=?)",
  ).run(changed.quote_id, changed.run_id);
  return { settlement: changed, receipt };
}

export function deliverFixtureResult(db, settlementId, report, options) {
  const settlement = row(db, "SELECT * FROM settlement WHERE id=?", [
    settlementId,
  ]);
  if (!settlement || settlement.status !== "confirmed")
    fail("DELIVERY_SETTLEMENT_UNCONFIRMED");
  const quote = getQuote(db, settlement.quote_id);
  const canonical = report.canonical_json || {
    pool_id: report.pool_id || "0.0.1001",
    reserves: report.reserves || { token_in: "1000", token_out: "2000" },
    quote: report.quote || {
      amount_in: settlement.observed_amount_minor,
      amount_out: "1990",
    },
    estimated_price_impact_bps: report.estimated_price_impact_bps ?? 10,
  };
  const resultHash = digest(canonical);
  const resultId = id("result", { settlementId, resultHash });
  const observation = {
    fresh: true,
    requeried: true,
    within_tolerance: true,
    source_block_reference: report.source_block_reference || "fixture-block-1",
    observed_at: report.observed_at || CONSENSUS,
  };
  const event = appendAuditEvent(
    db,
    settlement.run_id,
    "result_delivered",
    canonical,
    {
      subjectDigest: resultHash,
      txId: "hcsTxId" in options ? options.hcsTxId : `fixture-hcs-${resultId}`,
      state: options.hcsState || "observed",
      observedAt: options.hcsObservedAt,
    },
  );
  insert(db, "service_result", {
    id: resultId,
    run_id: settlement.run_id,
    request_id: quote.request_id,
    quote_id: quote.id,
    settlement_id: settlement.id,
    pool_id: canonical.pool_id,
    reserves_json: JSON.stringify(canonical.reserves),
    quote_json: JSON.stringify(canonical.quote),
    estimated_price_impact_bps: canonical.estimated_price_impact_bps,
    source_observation_json: JSON.stringify(observation),
    data_timestamp: report.data_timestamp || iso(),
    source_block_reference: observation.source_block_reference,
    source_observed_at: observation.observed_at,
    canonical_json: JSON.stringify(canonical),
    private_result_json: null,
    source_fresh: 1,
    source_requeried: 1,
    within_tolerance: 1,
    result_sha256: resultHash,
    delivery_state: "pending",
    verification_state: "verified",
    hcs_event_id: event.id,
    created_at: iso(),
  });
  if (options.deferDeliveryTransition) {
    const pending = row(db, "SELECT * FROM service_result WHERE id=?", [
      resultId,
    ]);
    return { result: pending, hcs_event: event, deferred: true };
  }
  const delivered = transition(
    db,
    "service_result",
    resultId,
    "delivered",
    {},
    options,
  );
  db.prepare("UPDATE service_request SET status='delivered' WHERE id=?").run(
    quote.request_id,
  );
  return { result: delivered, hcs_event: event };
}

export function addRevenueLedger(db, settlementId, options) {
  const settlement = row(db, "SELECT * FROM settlement WHERE id=?", [
    settlementId,
  ]);
  const evidenceHash = digest({ revenue: settlement.id, tx: settlement.tx_id });
  const event = appendAuditEvent(
    db,
    settlement.run_id,
    "ledger",
    { settlement_id: settlement.id, tx_id: settlement.tx_id },
    {
      subjectDigest: evidenceHash,
      txId:
        "hcsTxId" in options
          ? options.hcsTxId
          : `fixture-hcs-ledger-${settlement.id}`,
      state: options.hcsState || "observed",
      observedAt: options.hcsObservedAt,
    },
  );
  return createLedgerEvent(
    db,
    {
      id: id("ledger", { revenue: settlement.id }),
      run_id: settlement.run_id,
      event_type: "revenue",
      amount_minor: settlement.observed_amount_minor,
      asset: settlement.asset,
      network: settlement.network,
      source: "fixture_settlement",
      payer: settlement.payer,
      recipient: settlement.recipient,
      tx_id: settlement.tx_id,
      settlement_id: settlement.id,
      evidence_hash: evidenceHash,
      audit_event_id: event.id,
      liveness: options.liveness || "mocked",
      created_at: iso(),
    },
    options,
  );
}

export function refundSettlement(db, settlementId, options) {
  const settlement = row(db, "SELECT * FROM settlement WHERE id=?", [
    settlementId,
  ]);
  if (!settlement) fail("SETTLEMENT_NOT_FOUND");
  const amount = options.amountMinor || settlement.observed_amount_minor;
  const reconciliation = JSON.stringify({
    consensus_timestamp: options.consensusTimestamp || CONSENSUS,
    mirror_observed: true,
  });
  transition(
    db,
    "settlement",
    settlementId,
    "refund_pending",
    {
      refund_amount_minor: amount,
      refund_recipient: settlement.payer,
      refund_asset: settlement.asset,
      refund_cap_minor:
        options.refundCapMinor || settlement.observed_amount_minor,
      refund_reconciliation_json: reconciliation,
    },
    options,
  );
  const refundTx = options.refundTxId || `fixture-refund-${settlementId}`;
  const refunded = transition(
    db,
    "settlement",
    settlementId,
    "refunded",
    { refund_tx_id: refundTx },
    options,
  );
  db.prepare(
    "UPDATE service_result SET delivery_state='refunded' WHERE settlement_id=? AND run_id=?",
  ).run(settlementId, settlement.run_id);
  const evidenceHash = digest({ refund: settlement.id, tx: refundTx });
  const event = appendAuditEvent(
    db,
    settlement.run_id,
    "ledger",
    { settlement_id: settlement.id, refund_tx_id: refundTx },
    {
      subjectDigest: evidenceHash,
      txId: `fixture-hcs-refund-${settlement.id}`,
    },
  );
  const ledger = createLedgerEvent(
    db,
    {
      id: id("ledger", { refund: settlement.id }),
      run_id: settlement.run_id,
      event_type: "refund",
      amount_minor: amount,
      asset: settlement.asset,
      network: settlement.network,
      source: "fixture_refund",
      payer: settlement.recipient,
      recipient: settlement.payer,
      tx_id: refundTx,
      settlement_id: settlement.id,
      evidence_hash: evidenceHash,
      audit_event_id: event.id,
      liveness: "mocked",
      created_at: iso(),
    },
    options,
  );
  return { settlement: refunded, ledger };
}

export function qualifyCounterparty(db, settlementId, input, options) {
  const settlement = row(db, "SELECT * FROM settlement WHERE id=?", [
    settlementId,
  ]);
  const quote = getQuote(db, settlement.quote_id);
  const request = row(db, "SELECT * FROM service_request WHERE id=?", [
    quote.request_id,
  ]);
  const attestation = input.attestation;
  const attestationDigest = digest(attestation);
  const evidence = {
    known_counterparty: true,
    attestation,
    attestation_digest: attestationDigest,
  };
  const proof = {
    buyer_id: settlement.payer,
    request_digest: request.request_digest,
    settlement_tx_id: settlement.tx_id,
    attestation_digest: attestationDigest,
  };
  const proofDigest = digest(proof);
  const qualification = {
    id: id("qualification", { settlementId }),
    run_id: settlement.run_id,
    buyer_id: settlement.payer,
    signer: settlement.payer,
    signature_algorithm: "ED25519",
    signature: input.sign(proofDigest),
    request_digest: request.request_digest,
    proof_digest: proofDigest,
    attestation_digest: attestationDigest,
    independence_evidence_digest: digest(evidence),
    settlement_id: settlementId,
    independence_evidence_json: JSON.stringify(evidence),
    status: input.status || "qualified",
    created_at: iso(),
  };
  insert(db, "counterparty_qualification", qualification);
  verifyRun(db, settlement.run_id, options);
  return qualification;
}

export function createHeldDefiEvidence(db, runId, options = {}) {
  const nonce = options.nonce || `defi-${runId}`;
  const expiry = options.expiry || "2027-01-01T00:00:00Z";
  const action = {
    network: HEDERA,
    action_type: "defi_swap",
    target: options.target || "0.0.1414040",
    selector: "exactInput",
    asset: options.asset || "0.0.15057",
    amount_minor: options.amountMinor || "1",
    nonce,
    expiry,
  };
  const actionHash = actionDigest(action);
  const policyId = id("policy", { defi: actionHash });
  insert(db, "policy_decision", {
    id: policyId,
    run_id: runId,
    action_digest: actionHash,
    action_type: action.action_type,
    network: HEDERA,
    target: action.target,
    action_selector: action.selector,
    amount_minor: action.amount_minor,
    asset: action.asset,
    ceiling_minor: action.amount_minor,
    nonce,
    expires_at: expiry,
    decision: "hold",
    reason_code: options.reason || "defi_not_in_commerce_scope",
    config_hash: options.policyConfigHash || digest({ policy: "fixture" }),
    created_at: iso(),
    hcs_event_id: null,
  });
  const event = appendAuditEvent(
    db,
    runId,
    "defi",
    { action_digest: actionHash, decision: "hold" },
    { subjectDigest: actionHash, txId: `fixture-hcs-defi-${runId}` },
  );
  const actionId = id("defi", { actionHash });
  insert(db, "defi_action", {
    id: actionId,
    run_id: runId,
    action_digest: actionHash,
    action_type: action.action_type,
    action_selector: action.selector,
    amount_minor: action.amount_minor,
    min_out: "0",
    asset: action.asset,
    signal_json: JSON.stringify({ fixture: true }),
    proposal_json: JSON.stringify({ nonce, expiry }),
    venue: "saucerswap_v2",
    network: HEDERA,
    target: action.target,
    policy_decision_id: policyId,
    execution_tx_id: null,
    execution_receipt_json: null,
    execution_observation_json: null,
    executed_amount_in: null,
    executed_amount_out: null,
    failure_reason: null,
    hcs_event_id: event.id,
    decision: "hold",
    status: "held",
    created_at: iso(),
  });
  verifyRun(db, runId, options);
  return {
    action_id: actionId,
    action_digest: actionHash,
    policy_decision_id: policyId,
    hcs_event_id: event.id,
  };
}

export function buildEvidenceExport(db, runId, options = {}) {
  const request = row(db, "SELECT * FROM service_request WHERE run_id=?", [
    runId,
  ]);
  const quote = row(db, "SELECT * FROM quote WHERE run_id=?", [runId]);
  const settlement = row(db, "SELECT * FROM settlement WHERE run_id=?", [
    runId,
  ]);
  const result = row(db, "SELECT * FROM service_result WHERE run_id=?", [
    runId,
  ]);
  const qualification = row(
    db,
    "SELECT * FROM counterparty_qualification WHERE run_id=?",
    [runId],
  );
  if (!request || !quote || !settlement || !result) fail("EXPORT_INCOMPLETE");
  const defi =
    row(
      db,
      "SELECT * FROM defi_action WHERE run_id=? ORDER BY created_at DESC LIMIT 1",
      [runId],
    ) || createHeldDefiEvidence(db, runId, options);
  const defiRow = defi.status
    ? defi
    : row(db, "SELECT * FROM defi_action WHERE id=?", [defi.action_id]);
  const defiEvent = row(db, "SELECT * FROM audit_event WHERE id=?", [
    defiRow.hcs_event_id,
  ]);
  const manifest = {
    version: 1,
    run_id: runId,
    generated_at: iso(),
    terms_digest: quote.terms_digest,
    receipt: JSON.parse(settlement.receipt_json),
    request_digest: request.request_digest,
    quote_digest: quote.terms_digest,
    result_sha256: result.result_sha256,
    settlement_receipt: JSON.parse(settlement.receipt_json),
    qualification_status: qualification?.status || "development_only",
    qualification_reference: qualification
      ? {
          qualification_id: qualification.id,
          proof_digest: qualification.proof_digest,
        }
      : null,
    policy_decisions: all(
      db,
      "SELECT id,action_digest,decision,reason_code,config_hash FROM policy_decision WHERE run_id=? ORDER BY created_at",
      [runId],
    ),
    hcs_references: all(
      db,
      "SELECT id,event_type,event_hash,topic_id,tx_id,state FROM audit_event WHERE run_id=? ORDER BY sequence_number",
      [runId],
    ),
    liveness: [{ component: "commerce", state: "mocked" }],
    redactions: ["private_request_json", "private_result_json", "private_keys"],
    defi_evidence: {
      state: defiRow.status,
      terminal: ["held", "rejected"].includes(defiRow.status),
      decision: defiRow.decision,
      reason_code:
        defiRow.decision === "hold" ? "defi_not_in_commerce_scope" : null,
      decision_reason: "defi_not_in_commerce_scope",
      action_digest: defiRow.action_digest,
      policy_decision_id: defiRow.policy_decision_id,
      hcs_evidence: {
        event_id: defiEvent.id,
        event_hash: defiEvent.event_hash,
        topic_id: defiEvent.topic_id,
        tx_id: defiEvent.tx_id,
        state: defiEvent.state,
      },
    },
  };
  const exportRow = {
    id: id("export", { runId, manifest }),
    run_id: runId,
    manifest_json: JSON.stringify(manifest),
    export_sha256: digest(manifest),
    created_at: iso(),
  };
  insert(db, "evidence_export", exportRow);
  verifyRun(db, runId, options);
  return { ...exportRow, manifest };
}
