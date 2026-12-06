import { createPublicKey, verify as cryptoVerify } from "node:crypto";
import {
  HEX128_RE,
  actionDigest,
  assertConsensusTimestamp,
  digest,
  parseJsonObject,
} from "./canonical.js";

export class IntegrityViolation extends Error {
  constructor(message, reasonCode = "INTEGRITY_VIOLATION") {
    super(message);
    this.name = "IntegrityViolation";
    this.reasonCode = reasonCode;
    this.statusCode = 409;
  }
}

function violation(message, reasonCode = "INTEGRITY_VIOLATION") {
  throw new IntegrityViolation(message, reasonCode);
}

function row(db, sql, args = []) {
  return db.prepare(sql).get(...args);
}

function all(db, sql, args = []) {
  return db.prepare(sql).all(...args);
}

function json(text, label = "JSON field") {
  try {
    return parseJsonObject(text, "INVALID_JSON_OBJECT");
  } catch {
    violation(`${label} is not a valid object`, "INVALID_JSON_OBJECT");
  }
}

function timestamp(value) {
  try {
    assertConsensusTimestamp(value);
    return true;
  } catch {
    return false;
  }
}

function publicKeyFromRaw(raw) {
  if (raw instanceof Uint8Array && raw.length === 32) {
    const prefix = Buffer.from("302a300506032b6570032100", "hex");
    return createPublicKey({
      key: Buffer.concat([prefix, Buffer.from(raw)]),
      format: "der",
      type: "spki",
    });
  }
  return raw;
}

export function verifyEd25519(signatureHex, messageHex, accountId, resolver) {
  try {
    if (!HEX128_RE.test(signatureHex || ""))
      throw new Error("malformed signature");
    const resolved = resolver?.(accountId);
    if (!resolved)
      violation("signer public key is unavailable", "SIGNER_KEY_UNAVAILABLE");
    const key = publicKeyFromRaw(resolved);
    const ok = cryptoVerify(
      null,
      Buffer.from(messageHex, "hex"),
      key,
      Buffer.from(signatureHex, "hex"),
    );
    if (!ok) throw new Error("signature mismatch");
  } catch (error) {
    if (error instanceof IntegrityViolation) throw error;
    violation(
      `invalid ED25519 signature: ${error.message}`,
      "INVALID_ED25519_SIGNATURE",
    );
  }
}

function checkQuote(db, quote, resolver) {
  const request = row(
    db,
    "SELECT * FROM service_request WHERE id=? AND run_id=?",
    [quote.request_id, quote.run_id],
  );
  if (!request) violation("quote request is missing", "QUOTE_REQUEST_MISSING");
  const terms = json(quote.terms_json, "quote terms");
  const expected = [
    "network",
    "quote_id",
    "nonce",
    "expiry",
    "asset",
    "amount_minor",
    "target",
    "buyer_id",
    "seller_account",
  ];
  if (
    Object.keys(terms).sort().join(",") !== expected.slice().sort().join(",") ||
    expected.some((key) => typeof terms[key] !== "string")
  ) {
    violation(
      "signed terms must have the closed typed member set",
      "OPEN_QUOTE_TERMS",
    );
  }
  const columns = {
    network: quote.network,
    quote_id: quote.id,
    nonce: quote.nonce,
    expiry: quote.expires_at,
    asset: quote.asset,
    amount_minor: quote.amount_minor,
    target: quote.target,
    buyer_id: quote.buyer_id,
    seller_account: quote.seller_id,
  };
  if (
    expected.some((key) => terms[key] !== columns[key]) ||
    quote.buyer_id !== request.buyer_id
  ) {
    violation(
      "quote columns do not equal signed terms or request identity",
      "QUOTE_TERMS_MISMATCH",
    );
  }
  if (quote.terms_digest !== digest(terms))
    violation("terms digest does not verify", "TERMS_DIGEST_MISMATCH");
  if (
    quote.signature_algorithm !== "ED25519" ||
    !HEX128_RE.test(quote.signature)
  ) {
    violation(
      "unsupported or malformed quote signature",
      "INVALID_QUOTE_SIGNATURE_FORMAT",
    );
  }
  verifyEd25519(quote.signature, quote.terms_digest, quote.signer, resolver);
  if (quote.status === "accepted") {
    if (!quote.acceptance_proof || !quote.witness_digest)
      violation(
        "accepted quote lacks acceptance witness",
        "MISSING_ACCEPTANCE_WITNESS",
      );
    const expectedWitness = digest({
      terms_digest: quote.terms_digest,
      signer: quote.signer,
      signature: quote.signature,
    });
    if (quote.witness_digest !== expectedWitness)
      violation("witness digest does not verify", "WITNESS_DIGEST_MISMATCH");
  }
}

function checkSettlement(db, settlement, resolver) {
  const quote = row(db, "SELECT * FROM quote WHERE id=? AND run_id=?", [
    settlement.quote_id,
    settlement.run_id,
  ]);
  const policy = row(
    db,
    "SELECT * FROM policy_decision WHERE id=? AND run_id=?",
    [settlement.policy_decision_id, settlement.run_id],
  );
  const request = row(
    db,
    "SELECT r.* FROM service_request r JOIN quote q ON q.request_id=r.id AND q.run_id=r.run_id WHERE q.id=? AND q.run_id=?",
    [settlement.quote_id, settlement.run_id],
  );
  if (!quote || !policy || !request)
    violation("settlement parent is missing", "SETTLEMENT_PARENT_MISSING");
  checkQuote(db, quote, resolver);
  if (quote.status !== "accepted" || settlement.payer !== request.buyer_id) {
    violation(
      "settlement requires an accepted quote and the request buyer payer",
      "SETTLEMENT_PAYER_MISMATCH",
    );
  }
  if (
    settlement.recipient !== quote.seller_id ||
    settlement.asset !== quote.asset ||
    settlement.network !== quote.network ||
    settlement.observed_amount_minor !== quote.amount_minor ||
    settlement.witness_digest !== quote.witness_digest
  ) {
    violation(
      "settlement economics or witness do not equal quote",
      "SETTLEMENT_ECONOMICS_MISMATCH",
    );
  }
  const expectedAction = actionDigest({
    network: quote.network,
    action_type: "service_settlement",
    target: quote.target,
    selector: "x402_settlement",
    asset: quote.asset,
    amount_minor: quote.amount_minor,
    nonce: quote.nonce,
    expiry: quote.expires_at,
  });
  if (settlement.action_digest !== expectedAction) {
    violation(
      "settlement action digest is not derived from canonical action fields",
      "SETTLEMENT_ACTION_DIGEST_MISMATCH",
    );
  }
  if (
    policy.decision !== "allow" ||
    policy.action_digest !== settlement.action_digest
  ) {
    violation(
      "settlement requires the matching allow decision",
      "SETTLEMENT_POLICY_MISMATCH",
    );
  }
  if (BigInt(policy.amount_minor) > BigInt(policy.ceiling_minor)) {
    violation(
      "policy amount exceeds configured ceiling",
      "POLICY_CEILING_EXCEEDED",
    );
  }
  const fields = {
    action_type: "service_settlement",
    target: quote.target,
    action_selector: "x402_settlement",
    asset: quote.asset,
    amount_minor: quote.amount_minor,
    nonce: quote.nonce,
    expires_at: quote.expires_at,
    network: quote.network,
  };
  if (Object.entries(fields).some(([key, value]) => policy[key] !== value)) {
    violation(
      "policy action fields do not equal quote",
      "POLICY_ACTION_FIELDS_MISMATCH",
    );
  }
  if (settlement.status === "confirmed") {
    const receipt = json(settlement.receipt_json, "settlement receipt");
    const required = [
      "tx_id",
      "payer",
      "recipient",
      "asset",
      "amount_minor",
      "network",
      "consensus_timestamp",
    ];
    if (
      Object.keys(receipt).sort().join(",") !==
        required.slice().sort().join(",") ||
      !timestamp(receipt.consensus_timestamp)
    ) {
      violation(
        "confirmed settlement receipt has invalid keys or consensus timestamp",
        "INVALID_SETTLEMENT_RECEIPT",
      );
    }
    const mapping = {
      tx_id: "tx_id",
      payer: "payer",
      recipient: "recipient",
      asset: "asset",
      amount_minor: "observed_amount_minor",
      network: "network",
    };
    if (
      Object.entries(mapping).some(([r, s]) => receipt[r] !== settlement[s])
    ) {
      violation(
        "confirmed settlement receipt does not match settlement",
        "SETTLEMENT_RECEIPT_MISMATCH",
      );
    }
  }
  if (["refund_pending", "refunded"].includes(settlement.status)) {
    if (
      !settlement.refund_amount_minor ||
      !settlement.refund_recipient ||
      !settlement.refund_asset ||
      !settlement.refund_cap_minor ||
      !settlement.refund_reconciliation_json
    ) {
      violation(
        "refund state lacks typed refund terms and reconciliation",
        "REFUND_TERMS_MISSING",
      );
    }
    const reconciliation = json(
      settlement.refund_reconciliation_json,
      "refund reconciliation",
    );
    if (!timestamp(reconciliation.consensus_timestamp)) {
      violation(
        "refund reconciliation lacks consensus timestamp",
        "INVALID_REFUND_CONSENSUS_TIMESTAMP",
      );
    }
    if (
      settlement.refund_recipient !== settlement.payer ||
      settlement.refund_asset !== settlement.asset
    ) {
      violation(
        "refund recipient or asset does not match payer and settlement asset",
        "REFUND_BINDING_MISMATCH",
      );
    }
    if (
      BigInt(settlement.refund_amount_minor) >
        BigInt(settlement.observed_amount_minor) ||
      BigInt(settlement.refund_amount_minor) >
        BigInt(settlement.refund_cap_minor)
    ) {
      violation(
        "refund amount exceeds settlement amount or configured cap",
        "REFUND_AMOUNT_EXCEEDS_BOUND",
      );
    }
  }
  if (settlement.status === "refunded" && !settlement.refund_tx_id)
    violation(
      "refunded settlement lacks refund transaction",
      "REFUND_TX_MISSING",
    );
  if (settlement.status === "refund_failed") {
    if (!settlement.refund_error)
      violation(
        "refund_failed settlement lacks refund_error",
        "REFUND_ERROR_MISSING",
      );
    if (settlement.refund_tx_id)
      violation(
        "refund_failed settlement must not retain a refund transaction id",
        "REFUND_FAILED_TX_FORBIDDEN",
      );
  }
}

function checkResult(db, result, resolver) {
  const quote = row(
    db,
    "SELECT * FROM quote WHERE id=? AND run_id=? AND request_id=?",
    [result.quote_id, result.run_id, result.request_id],
  );
  const request = row(
    db,
    "SELECT * FROM service_request WHERE id=? AND run_id=?",
    [result.request_id, result.run_id],
  );
  if (!quote || !request || quote.buyer_id !== request.buyer_id)
    violation(
      "result request and quote do not agree",
      "RESULT_PARENT_MISMATCH",
    );
  if (
    result.result_sha256 !==
    digest(json(result.canonical_json, "canonical result"))
  ) {
    violation(
      "result canonical bytes do not match result_sha256",
      "RESULT_DIGEST_MISMATCH",
    );
  }
  const observation = json(
    result.source_observation_json,
    "source observation",
  );
  const required = [
    "fresh",
    "requeried",
    "within_tolerance",
    "source_block_reference",
    "observed_at",
  ];
  if (
    Object.keys(observation).sort().join(",") !==
      required.slice().sort().join(",") ||
    observation.fresh !== Boolean(result.source_fresh) ||
    observation.requeried !== Boolean(result.source_requeried) ||
    observation.within_tolerance !== Boolean(result.within_tolerance) ||
    observation.source_block_reference !== result.source_block_reference ||
    observation.observed_at !== result.source_observed_at
  ) {
    violation(
      "source observation does not match typed result columns",
      "SOURCE_OBSERVATION_MISMATCH",
    );
  }
  if (result.delivery_state === "delivered") {
    const settlement = row(
      db,
      "SELECT * FROM settlement WHERE id=? AND run_id=? AND quote_id=?",
      [result.settlement_id, result.run_id, result.quote_id],
    );
    if (!settlement || settlement.status !== "confirmed")
      violation(
        "delivered result requires confirmed settlement",
        "DELIVERY_SETTLEMENT_UNCONFIRMED",
      );
    checkSettlement(db, settlement, resolver);
    const event = row(db, "SELECT * FROM audit_event WHERE id=? AND run_id=?", [
      result.hcs_event_id,
      result.run_id,
    ]);
    if (
      !event ||
      event.state !== "observed" ||
      event.event_type !== "result_delivered" ||
      !event.tx_id ||
      !event.observed_at ||
      event.payload_digest !== result.result_sha256
    ) {
      violation(
        "delivery event is not observed and bound to the result hash",
        "DELIVERY_EVENT_MISMATCH",
      );
    }
    if (!(
      result.verification_state === "verified" &&
      result.source_fresh === 1 &&
      result.source_requeried === 1 &&
      result.within_tolerance === 1
    )) {
      violation(
        "delivered result lacks independent fresh verification",
        "RESULT_VERIFICATION_INCOMPLETE",
      );
    }
  }
  if (result.delivery_state === "refunded") {
    const settlement = row(
      db,
      "SELECT * FROM settlement WHERE id=? AND run_id=? AND quote_id=?",
      [result.settlement_id, result.run_id, result.quote_id],
    );
    if (!settlement || settlement.status !== "refunded")
      violation(
        "refunded result requires refunded settlement",
        "REFUNDED_RESULT_SETTLEMENT_MISMATCH",
      );
  }
}

function checkQualification(db, qualification, resolver, lists) {
  if (qualification.status !== "qualified") return;
  const settlement = row(
    db,
    "SELECT * FROM settlement WHERE id=? AND run_id=?",
    [qualification.settlement_id, qualification.run_id],
  );
  if (!settlement || settlement.status !== "confirmed" || !settlement.tx_id)
    violation(
      "qualified counterparty needs confirmed settlement",
      "QUALIFICATION_SETTLEMENT_UNCONFIRMED",
    );
  const request = row(
    db,
    "SELECT r.* FROM service_request r JOIN quote q ON q.request_id=r.id AND q.run_id=r.run_id WHERE q.id=? AND q.run_id=?",
    [settlement.quote_id, settlement.run_id],
  );
  if (
    !request ||
    request.request_digest !== qualification.request_digest ||
    qualification.buyer_id !== settlement.payer
  ) {
    violation(
      "qualification request digest or buyer is not tied to settlement",
      "QUALIFICATION_BINDING_MISMATCH",
    );
  }
  if (
    (lists.builderAccounts || []).includes(qualification.buyer_id) ||
    !(lists.knownCounterparties || []).includes(qualification.buyer_id)
  ) {
    violation(
      "qualification buyer is not in the operator known-counterparty list",
      "COUNTERPARTY_NOT_INDEPENDENT",
    );
  }
  const evidence = json(
    qualification.independence_evidence_json,
    "independence evidence",
  );
  if (
    Object.keys(evidence).sort().join(",") !==
      "attestation,attestation_digest,known_counterparty" ||
    evidence.known_counterparty !== true
  ) {
    violation(
      "qualification evidence must use the canonical known-counterparty shape",
      "QUALIFICATION_EVIDENCE_SHAPE_INVALID",
    );
  }
  const attestation = evidence.attestation;
  if (
    !attestation ||
    Object.keys(attestation).sort().join(",") !==
      "contact_handle,date,method,name_or_team" ||
    Object.values(attestation).some((value) => !value)
  ) {
    violation(
      "qualification attestation is incomplete",
      "QUALIFICATION_ATTESTATION_INCOMPLETE",
    );
  }
  const attestationDigest = digest(attestation);
  if (
    qualification.attestation_digest !== attestationDigest ||
    evidence.attestation_digest !== attestationDigest ||
    qualification.independence_evidence_digest !== digest(evidence)
  ) {
    violation(
      "qualification attestation or independence digest does not verify",
      "QUALIFICATION_DIGEST_MISMATCH",
    );
  }
  const proof = {
    buyer_id: settlement.payer,
    request_digest: qualification.request_digest,
    settlement_tx_id: settlement.tx_id,
    attestation_digest: attestationDigest,
  };
  if (qualification.proof_digest !== digest(proof))
    violation(
      "qualification proof digest does not verify",
      "QUALIFICATION_PROOF_MISMATCH",
    );
  if (qualification.signer !== qualification.buyer_id)
    violation(
      "qualification signer is not the buyer",
      "QUALIFICATION_SIGNER_MISMATCH",
    );
  verifyEd25519(
    qualification.signature,
    qualification.proof_digest,
    qualification.signer,
    resolver,
  );
}

function checkDefi(db, action) {
  const proposal = json(action.proposal_json, "DeFi proposal");
  const expected = actionDigest({
    network: action.network,
    action_type: action.action_type,
    target: action.target,
    selector: action.action_selector,
    asset: action.asset,
    amount_minor: action.amount_minor,
    nonce: proposal.nonce || "",
    expiry: proposal.expiry || "",
  });
  if (action.action_digest !== expected)
    violation(
      "DeFi action digest is not derived from canonical action fields",
      "DEFI_ACTION_DIGEST_MISMATCH",
    );
  if (action.status === "proposed") return;
  const policy = row(
    db,
    "SELECT * FROM policy_decision WHERE id=? AND run_id=?",
    [action.policy_decision_id, action.run_id],
  );
  if (!policy)
    violation("DeFi policy decision is missing", "DEFI_POLICY_MISSING");
  const expectedDecision = {
    rejected: "reject",
    held: "hold",
    allowed: "allow",
    submitted: "allow",
    confirmed: "allow",
    failed: "allow",
  }[action.status];
  if (
    policy.decision !== expectedDecision ||
    action.decision !== expectedDecision ||
    policy.action_digest !== action.action_digest
  ) {
    violation(
      "DeFi status, decision, and policy do not agree",
      "DEFI_DECISION_MISMATCH",
    );
  }
  for (const key of [
    "action_type",
    "action_selector",
    "amount_minor",
    "asset",
    "target",
    "network",
  ]) {
    if (policy[key] !== action[key])
      violation(
        "DeFi policy economics do not match action",
        "DEFI_POLICY_ECONOMICS_MISMATCH",
      );
  }
  if (
    policy.decision === "allow" &&
    BigInt(policy.amount_minor) > BigInt(policy.ceiling_minor)
  ) {
    violation(
      "DeFi policy amount exceeds configured ceiling",
      "POLICY_CEILING_EXCEEDED",
    );
  }
  if (["rejected", "held", "confirmed"].includes(action.status)) {
    const event = row(db, "SELECT * FROM audit_event WHERE id=? AND run_id=?", [
      action.hcs_event_id,
      action.run_id,
    ]);
    if (
      !event ||
      event.state !== "observed" ||
      !event.tx_id ||
      !event.observed_at ||
      event.event_type !== "defi" ||
      event.subject_digest !== action.action_digest
    ) {
      violation(
        "DeFi state lacks observed transaction-backed HCS evidence",
        "DEFI_EVIDENCE_MISMATCH",
      );
    }
  }
  if (action.status === "confirmed") {
    const receipt = json(
      action.execution_receipt_json,
      "DeFi execution receipt",
    );
    const obs = json(
      action.execution_observation_json,
      "DeFi execution observation",
    );
    if (
      Object.keys(receipt).sort().join(",") !==
        "action_digest,amount_in,amount_out,consensus_timestamp,tx_id" ||
      receipt.tx_id !== action.execution_tx_id ||
      receipt.action_digest !== action.action_digest ||
      receipt.amount_in !== action.amount_minor ||
      BigInt(receipt.amount_out) < BigInt(action.min_out) ||
      !timestamp(receipt.consensus_timestamp)
    ) {
      violation(
        "confirmed DeFi receipt is not bound to transaction memo and amounts",
        "DEFI_RECEIPT_MISMATCH",
      );
    }
    if (
      Object.keys(obs).sort().join(",") !==
        "consensus_timestamp,tx_id,verified" ||
      obs.verified !== true ||
      obs.tx_id !== action.execution_tx_id ||
      !timestamp(obs.consensus_timestamp)
    ) {
      violation(
        "confirmed DeFi observation is not typed and transaction-bound",
        "DEFI_OBSERVATION_MISMATCH",
      );
    }
  }
  if (action.status === "failed" && !action.failure_reason)
    violation(
      "failed DeFi action lacks failure reason",
      "DEFI_FAILURE_REASON_MISSING",
    );
}

function checkHcsLinks(db, runId) {
  for (const item of all(
    db,
    "SELECT * FROM policy_decision WHERE run_id=? AND hcs_event_id IS NOT NULL",
    [runId],
  )) {
    const event = row(db, "SELECT * FROM audit_event WHERE id=? AND run_id=?", [
      item.hcs_event_id,
      runId,
    ]);
    if (
      !event ||
      event.event_type !== "policy" ||
      event.subject_digest !== item.action_digest
    )
      violation("policy HCS link is unrelated", "POLICY_HCS_LINK_MISMATCH");
  }
  for (const item of all(db, "SELECT * FROM ledger_event WHERE run_id=?", [
    runId,
  ])) {
    const event = row(db, "SELECT * FROM audit_event WHERE id=? AND run_id=?", [
      item.audit_event_id,
      runId,
    ]);
    if (
      !event ||
      event.event_type !== "ledger" ||
      event.subject_digest !== item.evidence_hash
    )
      violation("ledger HCS link is unrelated", "LEDGER_HCS_LINK_MISMATCH");
  }
  for (const item of all(
    db,
    "SELECT * FROM defi_action WHERE run_id=? AND hcs_event_id IS NOT NULL",
    [runId],
  )) {
    const event = row(db, "SELECT * FROM audit_event WHERE id=? AND run_id=?", [
      item.hcs_event_id,
      runId,
    ]);
    if (
      !event ||
      event.event_type !== "defi" ||
      event.subject_digest !== item.action_digest
    )
      violation("DeFi HCS link is unrelated", "DEFI_HCS_LINK_MISMATCH");
  }
}

function checkIdentity(db) {
  for (const item of all(db, "SELECT * FROM agent_identity")) {
    if (item.identity_type === "root" && item.parent_id !== null)
      violation("root identity has a parent", "ROOT_IDENTITY_HAS_PARENT");
    if (item.identity_type === "agent") {
      const parent = row(
        db,
        "SELECT * FROM agent_identity WHERE id=? AND network=?",
        [item.parent_id, item.network],
      );
      if (!parent || parent.identity_type !== "root")
        violation(
          "agent identity lacks same-network root parent",
          "AGENT_ROOT_PARENT_MISSING",
        );
    }
  }
  for (const item of all(db, "SELECT * FROM identity_record WHERE live=1")) {
    if (item.readback_status !== "resolved" || !item.tx_ref || !item.block_hash)
      violation(
        "live identity record lacks read-back evidence",
        "IDENTITY_READBACK_MISSING",
      );
  }
}

function checkRegistry(db, runId) {
  const used = [];
  for (const item of all(
    db,
    "SELECT network,tx_id,refund_tx_id,id FROM settlement WHERE run_id=?",
    [runId],
  )) {
    if (item.tx_id)
      used.push([item.network, item.tx_id, "settlement_payment", item.id]);
    if (item.refund_tx_id)
      used.push([
        item.network,
        item.refund_tx_id,
        "settlement_refund",
        item.id,
      ]);
  }
  for (const item of all(
    db,
    "SELECT network,execution_tx_id,id FROM defi_action WHERE run_id=?",
    [runId],
  )) {
    if (item.execution_tx_id)
      used.push([
        item.network,
        item.execution_tx_id,
        "defi_execution",
        item.id,
      ]);
  }
  const seen = new Set();
  for (const [network, tx, use, owner] of used) {
    const key = `${network}|${tx}`;
    if (seen.has(key))
      violation(
        "transaction reused across payment, refund, and execution categories",
        "TRANSACTION_REPLAY",
      );
    seen.add(key);
    const reg = row(db, "SELECT * FROM chain_tx WHERE network=? AND tx_id=?", [
      network,
      tx,
    ]);
    if (!reg || reg.use_type !== use || reg.owner_id !== owner)
      violation(
        "transaction registry does not match source row",
        "CHAIN_TX_REGISTRY_MISMATCH",
      );
  }
  for (const item of all(
    db,
    "SELECT * FROM ledger_event WHERE run_id=? AND tx_id IS NOT NULL",
    [runId],
  )) {
    const reg = row(db, "SELECT * FROM chain_tx WHERE network=? AND tx_id=?", [
      item.network,
      item.tx_id,
    ]);
    const expected =
      item.event_type === "network_fee"
        ? "network_fee"
        : item.event_type === "refund"
          ? "settlement_refund"
          : "settlement_payment";
    if (!reg || reg.use_type !== expected)
      violation(
        "ledger transaction is not registered as evidence",
        "LEDGER_TX_REGISTRY_MISMATCH",
      );
  }
}

function checkExports(db, runId, _options) {
  for (const item of all(db, "SELECT * FROM evidence_export WHERE run_id=?", [
    runId,
  ])) {
    const manifest = json(item.manifest_json, "export manifest");
    const requiredKeys = [
      "version",
      "run_id",
      "request_digest",
      "quote_digest",
      "result_sha256",
      "settlement_receipt",
      "defi_evidence",
      "qualification_status",
      "policy_decisions",
      "hcs_references",
      "liveness",
      "redactions",
    ];
    if (
      requiredKeys.some((key) => !(key in manifest)) ||
      manifest.run_id !== runId
    ) {
      violation(
        "export manifest is incomplete or bound to another run",
        "EXPORT_MANIFEST_MISMATCH",
      );
    }
    if (item.export_sha256 !== digest(manifest)) {
      violation(
        "export sha256 does not recompute from canonical manifest",
        "EXPORT_DIGEST_MISMATCH",
      );
    }
    const resultRow = row(
      db,
      "SELECT result_sha256 FROM service_result WHERE run_id=?",
      [runId],
    );
    if (resultRow && manifest.result_sha256 !== resultRow.result_sha256) {
      violation(
        "export result digest does not match run projection",
        "EXPORT_RESULT_MISMATCH",
      );
    }
  }
}

function enforcePolicyConfiguration(db, runId, options) {
  if (!options.policyConfigHash) return;
  for (const item of all(
    db,
    "SELECT config_hash FROM policy_decision WHERE run_id=?",
    [runId],
  )) {
    if (item.config_hash !== options.policyConfigHash) {
      violation(
        "policy decision was not made by the committed configuration hash",
        "POLICY_CONFIG_HASH_MISMATCH",
      );
    }
  }
}

function checkAuditChain(db, runId) {
  let previous = null;
  for (const item of all(
    db,
    "SELECT * FROM audit_event WHERE run_id=? ORDER BY sequence_number",
    [runId],
  )) {
    const payload = json(item.payload_json, "audit payload");
    if (item.payload_digest !== digest(payload))
      violation(
        "audit payload digest mismatch",
        "AUDIT_PAYLOAD_DIGEST_MISMATCH",
      );
    const preimage = {
      version: item.envelope_version,
      run_id: runId,
      sequence: item.sequence_number,
      event_type: item.event_type,
      prev_hash: item.prev_hash,
      payload_digest: item.payload_digest,
    };
    if (item.event_hash !== digest(preimage))
      violation(
        "audit event hash preimage mismatch",
        "AUDIT_EVENT_HASH_MISMATCH",
      );
    if (!previous) {
      if (item.sequence_number !== 0 || item.prev_hash !== null)
        violation(
          "audit chain must start at sequence zero",
          "AUDIT_CHAIN_START_INVALID",
        );
    } else if (item.prev_hash !== previous.event_hash) {
      violation(
        "audit chain previous hash mismatch",
        "AUDIT_CHAIN_PREVIOUS_MISMATCH",
      );
    }
    if (["invalid", "stale", "reset"].includes(item.state)) {
      const transitionEvent = row(
        db,
        "SELECT id FROM audit_event WHERE run_id=? AND event_type='evidence_state_changed' AND json_extract(payload_json,'$.changed_event_id')=? AND json_extract(payload_json,'$.to')=?",
        [runId, item.id, item.state],
      );
      if (!transitionEvent)
        violation(
          "missing evidence transition event",
          "EVIDENCE_TRANSITION_MISSING",
        );
    }
    previous = item;
  }
}

export function verifyRun(db, runId, options = {}) {
  const resolver = options.resolvePublicKey || (() => null);
  if (!row(db, "SELECT id FROM demo_run WHERE id=?", [runId]))
    violation("unknown run", "UNKNOWN_RUN");
  for (const item of all(db, "SELECT * FROM quote WHERE run_id=?", [runId]))
    checkQuote(db, item, resolver);
  for (const item of all(db, "SELECT * FROM settlement WHERE run_id=?", [
    runId,
  ]))
    checkSettlement(db, item, resolver);
  for (const item of all(db, "SELECT * FROM service_result WHERE run_id=?", [
    runId,
  ]))
    checkResult(db, item, resolver);
  for (const item of all(
    db,
    "SELECT * FROM counterparty_qualification WHERE run_id=?",
    [runId],
  ))
    checkQualification(db, item, resolver, options);
  for (const item of all(db, "SELECT * FROM defi_action WHERE run_id=?", [
    runId,
  ]))
    checkDefi(db, item);
  checkHcsLinks(db, runId);
  checkIdentity(db);
  checkRegistry(db, runId);
  checkExports(db, runId, options);
  enforcePolicyConfiguration(db, runId, options);
  checkAuditChain(db, runId);
  return { ok: true, run_id: runId };
}
