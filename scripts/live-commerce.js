// Live end-to-end commerce loop on Hedera testnet:
// signed quote -> acceptance -> REAL HBAR payment (memo = terms digest)
// -> mirror-verified settlement -> live SaucerSwap pool report delivery
// -> real HCS evidence -> revenue ledger -> counterparty qualification.
// The buyer is operator-created and therefore labeled builder-controlled:
// this proves the pipeline, not independent revenue.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createPublicKey } from "node:crypto";
import {
  AccountCreateTransaction,
  Client,
  Hbar,
  HbarUnit,
  PrivateKey,
  TransferTransaction,
} from "@hiero-ledger/sdk";
import { loadLocalEnv } from "../src/config/testnet.js";
import { createDatabase } from "../src/db/migrate.js";
import {
  acceptQuote,
  addRevenueLedger,
  buildEvidenceExport,
  confirmFixtureSettlement,
  createServiceRequestAndQuote,
  deliverFixtureResult,
  qualifyCounterparty,
} from "../src/commerce/commerce.js";
import { buildLivePoolReport } from "../src/commerce/live-report.js";
import {
  createHcsPublisher,
  publishEnvelope,
  observeEnvelope,
} from "../src/evidence/hcs-adapter.js";
import { buildEnvelope } from "../src/evidence/hcs.js";

const MIRROR =
  process.env.HEDERA_MIRROR_BASE_URL || "https://testnet.mirrornode.hedera.com";
const ARTIFACT = "3_implementation/plan/evidence/live-commerce.json";
const WHBAR = "0.0.15058";
const SAUCE = "0.0.1183558";
const PRICE_TINYBAR = "1000000"; // 0.01 HBAR service price
const ED25519_SPKI_PREFIX = "302a300506032b6570032100";

const out = {
  generated_at: new Date().toISOString(),
  status: "NOT RUN",
  live: true,
  counterparty_independence: "builder_controlled",
  secret_values_logged: false,
  stages: {},
  errors: [],
};

function finish(status, reason) {
  out.status = status;
  if (reason) out.reason = reason;
  writeFileSync(ARTIFACT, JSON.stringify(out, null, 2) + "\n");
  console.log(JSON.stringify(out, null, 2));
  process.exit(0);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
async function mirrorGet(path) {
  const res = await fetch(`${MIRROR}/api/v1${path}`);
  if (!res.ok) throw new Error(`mirror ${path} http ${res.status}`);
  return res.json();
}
function mirrorTxId(txId) {
  const m = txId.match(/^(.+)@(\d+)\.(\d+)$/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : txId;
}
async function mirrorTransaction(txId, attempts = 12) {
  const encoded = mirrorTxId(txId);
  for (let i = 0; i < attempts; i += 1) {
    try {
      const data = await mirrorGet(`/transactions/${encoded}`);
      if (data.transactions?.[0]) return data.transactions[0];
    } catch {
      /* not yet mirrored */
    }
    await sleep(5000);
  }
  throw new Error(`mirror timeout ${txId}`);
}

function signWith(key) {
  return (hex) =>
    Buffer.from(key.sign(Buffer.from(hex, "hex"))).toString("hex");
}

async function mirrorKeyResolver(accountId, attempts = 12) {
  let account;
  for (let i = 0; i < attempts; i += 1) {
    try {
      account = await mirrorGet(`/accounts/${accountId}`);
      break;
    } catch (error) {
      if (i === attempts - 1) throw error;
      await sleep(5000);
    }
  }
  const keyHex = account.key?.key;
  if (!keyHex) return null;
  if (/^[0-9a-fA-F]{64}$/.test(keyHex)) {
    return createPublicKey({
      key: Buffer.from(ED25519_SPKI_PREFIX + keyHex, "hex"),
      format: "der",
      type: "spki",
    });
  }
  if (keyHex.startsWith(ED25519_SPKI_PREFIX)) {
    return createPublicKey({
      key: Buffer.from(keyHex, "hex"),
      format: "der",
      type: "spki",
    });
  }
  return null; // ECDSA or complex keys: no ED25519 verification available
}

async function publishAuditEvidence(db, eventId, env, hcsClient, options) {
  const auditRow = db
    .prepare("SELECT * FROM audit_event WHERE id=?")
    .get(eventId);
  const envelope = buildEnvelope({
    run_id: auditRow.run_id,
    sequence: auditRow.sequence_number,
    event_type: auditRow.event_type,
    prev_hash: auditRow.prev_hash,
    payload: JSON.parse(auditRow.payload_json),
    topic_id: env.HEDERA_HCS_TOPIC_ID,
  });
  const publication = await publishEnvelope(
    hcsClient,
    env.HEDERA_HCS_TOPIC_ID,
    envelope,
  );
  let observation = { consensus_observed: false };
  for (
    let attempt = 0;
    attempt < 15 && !observation.consensus_observed;
    attempt += 1
  ) {
    await sleep(6000);
    observation = await observeEnvelope(
      MIRROR,
      env.HEDERA_HCS_TOPIC_ID,
      envelope,
    );
  }
  if (!observation.consensus_observed)
    throw new Error("HCS envelope not mirror-observed within deadline");
  const { transition } = await import("../src/domain/transition.js");
  transition(
    db,
    "audit_event",
    eventId,
    "observed",
    {
      tx_id: publication.tx_id,
      observed_at: observation.consensus_timestamp,
    },
    options,
  );
  return { publication, observation };
}

async function main() {
  const env = loadLocalEnv();
  if (!env.HEDERA_PAYER_ACCOUNT_ID || !env.HEDERA_PAYER_PRIVATE_KEY)
    return finish("NOT RUN", "payer credentials absent");
  if (!env.QUOTE_SIGNER_ACCOUNT_ID || !env.QUOTE_SIGNER_PRIVATE_KEY)
    return finish("NOT RUN", "quote signer credentials absent");
  if (!env.HEDERA_HCS_TOPIC_ID) return finish("NOT RUN", "HCS topic id absent");

  const payerKey = PrivateKey.fromStringECDSA(env.HEDERA_PAYER_PRIVATE_KEY);
  const quoteKey = /^[0-9a-fA-F]{64}$/.test(env.QUOTE_SIGNER_PRIVATE_KEY)
    ? PrivateKey.fromStringED25519(env.QUOTE_SIGNER_PRIVATE_KEY)
    : PrivateKey.fromString(env.QUOTE_SIGNER_PRIVATE_KEY);
  const operator = Client.forTestnet();
  operator.setOperator(env.HEDERA_PAYER_ACCOUNT_ID, payerKey);
  const seller = env.HEDERA_PAYER_ACCOUNT_ID;

  // 1. buyer account: fresh ED25519, operator-funded, builder-controlled
  let buyerKey, buyerId;
  const buyerFile = "data/buyer-account.json";
  if (existsSync(buyerFile)) {
    const saved = JSON.parse(readFileSync(buyerFile, "utf8"));
    buyerKey = PrivateKey.fromStringED25519(saved.private_key);
    buyerId = saved.account_id;
    out.stages.buyer_account = {
      account_id: buyerId,
      control: "builder_controlled",
      reused: true,
    };
  } else {
    buyerKey = PrivateKey.generateED25519();
    const createTx = await new AccountCreateTransaction()
      .setKey(buyerKey.publicKey)
      .setInitialBalance(new Hbar(5))
      .execute(operator);
    const buyerReceipt = await createTx.getReceipt(operator);
    buyerId = buyerReceipt.accountId.toString();
    writeFileSync(
      buyerFile,
      JSON.stringify({ account_id: buyerId, private_key: buyerKey.toString() }),
    );
    out.stages.buyer_account = {
      account_id: buyerId,
      control: "builder_controlled",
      create_tx: createTx.transactionId.toString(),
    };
  }
  const buyerClient = Client.forTestnet();
  buyerClient.setOperator(buyerId, buyerKey);

  // options wired to live keys and mirror resolution
  const keyCache = new Map();
  const options = {
    signerAccount: env.QUOTE_SIGNER_ACCOUNT_ID,
    sellerAccount: seller,
    sign: signWith(quoteKey),
    resolvePublicKey: (_account) => null, // replaced async below where needed
    knownCounterparties: [buyerId],
    builderAccounts: [
      seller,
      env.QUOTE_SIGNER_ACCOUNT_ID,
      env.POLICY_SIGNER_ACCOUNT_ID,
      env.HCS_PUBLISHER_ACCOUNT_ID,
    ].filter(Boolean),
    asset: "HBAR",
    amountMinor: PRICE_TINYBAR,
  };
  // synchronous resolver backed by a pre-fetched cache
  for (const id of [buyerId, env.QUOTE_SIGNER_ACCOUNT_ID]) {
    keyCache.set(id, await mirrorKeyResolver(id));
  }
  options.resolvePublicKey = (account) => keyCache.get(account) || null;

  // 2. signed service request + quote
  const db = createDatabase("data/live-commerce.db");
  const input = {
    buyer_id: buyerId,
    token_in: WHBAR,
    token_out: SAUCE,
    trade_size_minor: PRICE_TINYBAR,
    requested_at: new Date().toISOString(),
    nonce: `live-${Date.now()}`,
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
  };
  const created = createServiceRequestAndQuote(db, input, options);
  out.stages.quote = {
    quote_id: created.quote_id,
    terms_digest: created.terms_digest,
    signer: env.QUOTE_SIGNER_ACCOUNT_ID,
  };

  // 3. acceptance
  const accepted = acceptQuote(
    db,
    created.quote_id,
    {
      terms_digest: created.terms_digest,
      nonce: input.nonce,
      expires_at: input.expires_at,
    },
    options,
  );

  // 4. REAL payment: buyer -> seller, memo = terms digest
  const payTx = new TransferTransaction()
    .addHbarTransfer(
      buyerId,
      new Hbar(-Number(PRICE_TINYBAR), HbarUnit.Tinybar),
    )
    .addHbarTransfer(seller, new Hbar(Number(PRICE_TINYBAR), HbarUnit.Tinybar))
    .setTransactionMemo(created.terms_digest);
  const payResponse = await payTx.execute(buyerClient);
  const payTxId = payResponse.transactionId.toString();
  out.stages.payment = {
    tx_id: payTxId,
    memo: created.terms_digest,
    amount_tinybar: PRICE_TINYBAR,
    explorer: `https://hashscan.io/testnet/transaction/${payTxId}`,
  };

  // 5. mirror reconciliation: memo, amount, recipient must match
  const observed = await mirrorTransaction(payTxId);
  const transfers = observed.transfers || [];
  const credit = transfers.find(
    (t) => t.account === seller && Number(t.amount) === Number(PRICE_TINYBAR),
  );
  const memoOk = (() => {
    try {
      return (
        Buffer.from(observed.memo_base64 || "", "base64").toString() ===
        created.terms_digest
      );
    } catch {
      return false;
    }
  })();
  if (!credit) throw new Error("payment amount/recipient not mirrored");
  if (!memoOk) throw new Error("payment memo does not match terms digest");
  out.stages.payment.consensus_timestamp = observed.consensus_timestamp;
  out.stages.payment.memo_verified = true;
  out.stages.payment.amount_verified = true;

  confirmFixtureSettlement(db, accepted.settlement_id, {
    ...options,
    txId: payTxId,
    consensusTimestamp: observed.consensus_timestamp,
  });

  // 6. live SaucerSwap pool report
  const report = await buildLivePoolReport({
    tokenIn: WHBAR,
    tokenOut: SAUCE,
    tradeSizeMinor: PRICE_TINYBAR,
  });
  if (!report.observation.within_tolerance)
    throw new Error("live report requery outside tolerance");
  out.stages.report = {
    pool_id: report.canonical.pool_id,
    amount_out: report.canonical.quote.amount_out,
    price_impact_bps: report.canonical.estimated_price_impact_bps,
    result_sha256: report.result_sha256,
    diff_bps: report.observation.diff_bps,
  };

  // 7. deliver with real HCS publication of the delivery evidence
  const delivered = deliverFixtureResult(
    db,
    accepted.settlement_id,
    {
      ...report.canonical,
      canonical_json: report.canonical,
      source_block_reference: report.observation.source_block_reference,
      observed_at: report.observation.observed_at,
      data_timestamp: report.data_timestamp,
    },
    {
      ...options,
      hcsTxId: null,
      hcsState: "pending",
      deferDeliveryTransition: true,
    },
  );
  const hcsClient = createHcsPublisher(env);
  const deliveryPublication = await publishAuditEvidence(
    db,
    delivered.hcs_event.id,
    env,
    hcsClient,
    options,
  );

  // 8. revenue ledger marked live
  {
    const { transition } = await import("../src/domain/transition.js");
    transition(
      db,
      "service_result",
      delivered.result.id,
      "delivered",
      {},
      options,
    );
    db.prepare("UPDATE service_request SET status='delivered' WHERE id=?").run(
      delivered.result.request_id,
    );
  }

  const ledger = addRevenueLedger(db, accepted.settlement_id, {
    ...options,
    liveness: "live",
    hcsTxId: null,
    hcsState: "pending",
  });
  const ledgerPublication = await publishAuditEvidence(
    db,
    ledger.audit_event_id,
    env,
    hcsClient,
    options,
  );

  out.stages.hcs_evidence = {
    delivery_tx_id: deliveryPublication.publication.tx_id,
    delivery_consensus_timestamp:
      deliveryPublication.observation.consensus_timestamp,
    ledger_tx_id: ledgerPublication.publication.tx_id,
    ledger_consensus_timestamp:
      ledgerPublication.observation.consensus_timestamp,
    consensus_observed: true,
    topic: env.HEDERA_HCS_TOPIC_ID,
    topic_explorer: `https://hashscan.io/testnet/topic/${env.HEDERA_HCS_TOPIC_ID}`,
  };

  // 9. counterparty qualification — signed by buyer, labeled builder-controlled
  const qualification = qualifyCounterparty(
    db,
    accepted.settlement_id,
    {
      attestation: {
        name_or_team: "operator self-purchase",
        contact_handle: "builder",
        method: "operator-created buyer account; development-only evidence",
        date: new Date().toISOString().slice(0, 10),
      },
      sign: signWith(buyerKey),
      status: "rejected",
    },
    options,
  );

  // 10. export proof + artifact
  const exported = buildEvidenceExport(db, created.run_id, options);
  out.stages.ledger = { liveness: ledger.liveness, tx_id: ledger.tx_id };
  out.stages.qualification = {
    status: qualification.status,
    proof_digest: qualification.proof_digest,
  };
  out.stages.export = {
    manifest_digest: exported.manifest_digest || exported.digest || null,
  };
  out.run_id = created.run_id;
  return finish("SUCCESS");
}

main().catch((error) => {
  out.errors.push(String(error.message || error));
  finish("FAILED", error.message);
});
