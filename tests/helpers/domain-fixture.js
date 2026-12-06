import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { createDatabase } from "../../src/db/migrate.js";
import {
  actionDigest,
  canonicalJson,
  digest,
} from "../../src/domain/canonical.js";

export function hex(buffer) {
  return Buffer.from(buffer).toString("hex");
}

export function makeKeypair() {
  const pair = generateKeyPairSync("ed25519");
  const rawPublic = pair.publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-32);
  return {
    privateKey: pair.privateKey,
    publicKeyRaw: rawPublic,
  };
}

export function signDigest(privateKey, digestHex) {
  return hex(cryptoSign(null, Buffer.from(digestHex, "hex"), privateKey));
}

export function insertRun(db, runId = "run-test") {
  db.prepare(
    "INSERT INTO demo_run(id,environment,reset_marker,live_mock_map_json,public_evidence_json,created_at) VALUES (?,?,?,?,?,?)",
  ).run(runId, "integration", "reset", "{}", "{}", "1760000000.000000000");
}

export function auditValues(db, runId, eventType, payload, options = {}) {
  const last = db
    .prepare(
      "SELECT event_hash,sequence_number FROM audit_event WHERE run_id=? ORDER BY sequence_number DESC LIMIT 1",
    )
    .get(runId);
  const sequence = options.sequence ?? (last ? last.sequence_number + 1 : 0);
  const prevHash =
    sequence === 0 ? null : (options.prevHash ?? last?.event_hash ?? null);
  const payloadDigest = digest(payload);
  const preimage = {
    version: 1,
    run_id: runId,
    sequence,
    event_type: eventType,
    prev_hash: prevHash,
    payload_digest: payloadDigest,
  };
  return {
    id: options.id ?? `${eventType}-${sequence}`,
    run_id: runId,
    envelope_version: 1,
    event_type: eventType,
    event_hash: digest(preimage),
    topic_id: options.topicId ?? "0.0.999",
    sequence_number: sequence,
    prev_hash: prevHash,
    tx_id: "txId" in options ? options.txId : `audit-${sequence}`,
    payload_json: JSON.stringify(payload),
    payload_digest: payloadDigest,
    subject_digest: options.subjectDigest ?? null,
    observed_at:
      "observedAt" in options ? options.observedAt : "1760000001.000000000",
    state: options.state ?? "observed",
  };
}

export function insertAudit(db, eventType, payload, options = {}) {
  const values = auditValues(
    db,
    options.runId ?? "run-test",
    eventType,
    payload,
    options,
  );
  const columns = Object.keys(values);
  db.prepare(
    `INSERT INTO audit_event(${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`,
  ).run(...Object.values(values));
  return values;
}

export function createValidCommerceFixture(options = {}) {
  const db = createDatabase(":memory:");
  const runId = options.runId ?? "run-test";
  insertRun(db, runId);
  const buyerKey = makeKeypair();
  const sellerKey = makeKeypair();
  const buyer = options.buyer ?? "0.0.1001";
  const seller = options.seller ?? "0.0.1002";
  const keys = {
    [buyer]: buyerKey.publicKeyRaw,
    [seller]: sellerKey.publicKeyRaw,
  };

  const requestDigest = digest({
    buyer_id: buyer,
    token_in: "0.0.15058",
    token_out: "0.0.1183558",
    trade_size_minor: "100000000",
  });
  db.prepare(
    `INSERT INTO service_request(id,run_id,buyer_id,token_in,token_out,trade_size_minor,private_request_json,requested_at,request_digest,status,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    "req-1",
    runId,
    buyer,
    "0.0.15058",
    "0.0.1183558",
    "100000000",
    null,
    "1760000000.000000000",
    requestDigest,
    "accepted",
    "1760000000.000000000",
  );

  const terms = {
    network: "hedera_testnet",
    quote_id: "quote-1",
    nonce: "nonce-1",
    expiry: "1760000300.000000000",
    asset: "USDC",
    amount_minor: "1000000",
    target: "0.0.1002",
    buyer_id: buyer,
    seller_account: seller,
  };
  const termsDigest = digest(terms);
  const signature =
    options.quoteSignature ?? signDigest(sellerKey.privateKey, termsDigest);
  const witnessDigest = digest({
    terms_digest: termsDigest,
    signer: seller,
    signature,
  });
  db.prepare(
    `INSERT INTO quote(id,run_id,request_id,buyer_id,seller_id,network,target,terms_json,terms_digest,witness_digest,signer,signature_algorithm,signature,acceptance_proof,amount_minor,asset,nonce,expires_at,accepted_at,rejected_at,reject_reason,status,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    "quote-1",
    runId,
    "req-1",
    buyer,
    seller,
    "hedera_testnet",
    "0.0.1002",
    JSON.stringify(terms),
    termsDigest,
    witnessDigest,
    seller,
    "ED25519",
    signature,
    digest({ acceptance: witnessDigest }),
    "1000000",
    "USDC",
    "nonce-1",
    "1760000300.000000000",
    "1760000002.000000000",
    null,
    null,
    "accepted",
    "1760000001.000000000",
  );

  const settlementAction = actionDigest({
    network: "hedera_testnet",
    action_type: "service_settlement",
    target: "0.0.1002",
    selector: "x402_settlement",
    asset: "USDC",
    amount_minor: "1000000",
    nonce: "nonce-1",
    expiry: "1760000300.000000000",
  });
  const configHash = digest({ policy: 1 });
  db.prepare(
    `INSERT INTO policy_decision(id,run_id,action_digest,action_type,network,target,action_selector,amount_minor,asset,ceiling_minor,nonce,expires_at,decision,reason_code,config_hash,created_at,hcs_event_id)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    "policy-1",
    runId,
    settlementAction,
    "service_settlement",
    "hedera_testnet",
    "0.0.1002",
    "x402_settlement",
    "1000000",
    "USDC",
    options.policyCeiling ?? "2000000",
    "nonce-1",
    "1760000300.000000000",
    options.policyDecision ?? "allow",
    "ALLOWED",
    configHash,
    "1760000002.000000000",
    null,
  );

  const settlementPayer = options.settlementPayer ?? buyer;
  const settlementRecipient = options.settlementRecipient ?? seller;
  const receipt = {
    tx_id: "settlement-tx-1",
    payer: settlementPayer,
    recipient: settlementRecipient,
    asset: "USDC",
    amount_minor: "1000000",
    network: "hedera_testnet",
    consensus_timestamp: "1760000003.000000000",
  };
  db.prepare(
    `INSERT INTO settlement(id,run_id,quote_id,policy_decision_id,action_digest,witness_digest,idempotency_key,network,tx_id,status,payer,recipient,asset,observed_amount_minor,receipt_json,refund_tx_id,refund_amount_minor,refund_recipient,refund_asset,refund_cap_minor,refund_error,refund_reconciliation_json,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    "settlement-1",
    runId,
    "quote-1",
    "policy-1",
    settlementAction,
    witnessDigest,
    digest({ idem: settlementAction }),
    "hedera_testnet",
    "settlement-tx-1",
    "confirmed",
    settlementPayer,
    settlementRecipient,
    "USDC",
    "1000000",
    JSON.stringify(receipt),
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    "1760000003.000000000",
  );
  db.prepare(
    "INSERT INTO chain_tx(network,tx_id,use_type,owner_id,created_at) VALUES (?,?,?,?,?)",
  ).run(
    "hedera_testnet",
    "settlement-tx-1",
    "settlement_payment",
    "settlement-1",
    "1760000003.000000000",
  );

  const canonical = {
    pool_id: "pool-1",
    quote: { amount_in: "100000000", amount_out: "50924502" },
    reserves: { a: "1", b: "2" },
    estimated_price_impact_bps: 5,
  };
  const resultDigest = digest(canonical);
  const event = insertAudit(db, "result_delivered", canonical, {
    runId,
    id: "event-result",
    txId: "hcs-tx-1",
    subjectDigest: resultDigest,
  });
  const observation = {
    fresh: true,
    requeried: true,
    within_tolerance: true,
    source_block_reference: "block-1",
    observed_at: "1760000004.000000000",
  };
  db.prepare(
    `INSERT INTO service_result(id,run_id,request_id,quote_id,settlement_id,pool_id,reserves_json,quote_json,estimated_price_impact_bps,source_observation_json,data_timestamp,source_block_reference,source_observed_at,canonical_json,private_result_json,source_fresh,source_requeried,within_tolerance,result_sha256,delivery_state,verification_state,hcs_event_id,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    "result-1",
    runId,
    "req-1",
    "quote-1",
    "settlement-1",
    "pool-1",
    canonicalJson(canonical.reserves),
    canonicalJson(canonical.quote),
    5,
    JSON.stringify(observation),
    "1760000004.000000000",
    "block-1",
    "1760000004.000000000",
    canonicalJson(canonical),
    null,
    1,
    1,
    1,
    resultDigest,
    options.resultDeliveryState ?? "delivered",
    options.resultVerificationState ?? "verified",
    event.id,
    "1760000004.000000000",
  );

  return {
    db,
    runId,
    buyer,
    seller,
    keys,
    buyerKey,
    sellerKey,
    requestDigest,
    terms,
    termsDigest,
    signature,
    witnessDigest,
    settlementAction,
    policyConfigHash: configHash,
    resultDigest,
    resolver: (account) => keys[account],
    resolvePublicKey: (account) => keys[account],
    knownCounterparties: [buyer],
    builderAccounts: ["0.0.operator"],
  };
}

export function expectReason(fn, reason) {
  try {
    fn();
  } catch (error) {
    if (error.reasonCode !== reason)
      throw new Error(
        `expected ${reason}, got ${error.reasonCode || error.code}: ${error.message}`,
      );
    return error;
  }
  throw new Error(`expected ${reason}, but operation succeeded`);
}
