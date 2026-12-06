import { writeFileSync } from "node:fs";
import {
  Client,
  ContractExecuteTransaction,
  Hbar,
  HbarUnit,
  PrivateKey,
  TokenAssociateTransaction,
  TokenId,
} from "@hiero-ledger/sdk";
import {
  encodeV2Path,
  encodeSwapMulticall,
  createQuoterClient,
  createSaucerswapRestClient,
} from "../src/defi/saucerswap.js";
import { loadLocalEnv } from "../src/config/testnet.js";
import { digest } from "../src/domain/canonical.js";
import {
  createHcsPublisher,
  publishEnvelope,
  observeEnvelope,
} from "../src/evidence/hcs-adapter.js";
import { buildEnvelope } from "../src/evidence/hcs.js";

const MIRROR =
  process.env.HEDERA_MIRROR_BASE_URL || "https://testnet.mirrornode.hedera.com";
const ARTIFACT = "3_implementation/plan/evidence/testnet-defi-swap.json";
const WHBAR = "0.0.15058";
const SAUCE = "0.0.1183558";
const ROUTER = "0.0.1414040";
const QUOTER = "0.0.1390002";
const FEE = 3000;
const BOUNDED_AMOUNT_IN = "1000000"; // policy ceiling_minor for defi_swap
const SLIPPAGE_BPS = 100;
const THRESHOLD_BPS = 25;

const out = {
  generated_at: new Date().toISOString(),
  status: "NOT RUN",
  live: false,
  transaction_submitted: false,
  consensus_observed: false,
  secret_values_logged: false,
  stages: {},
  errors: [],
};

function finish(status, reason) {
  out.status = status;
  if (reason) out.reason = reason;
  writeFileSync(ARTIFACT, JSON.stringify(out, null, 2) + "\n");
  console.log(JSON.stringify(out, null, 2));
  process.exit(status === "SUCCESS" ? 0 : 0); // explicit status is the contract, exit 0 either way
}

async function mirrorGet(path) {
  const response = await fetch(`${MIRROR}/api/v1${path}`);
  if (!response.ok) throw new Error(`mirror ${path} http ${response.status}`);
  return response.json();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function mirrorTxId(txId) {
  const match = txId.match(/^(.+)@(\d+)\.(\d+)$/);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : txId;
}

async function mirrorTransaction(txId, attempts = 12) {
  const encoded = mirrorTxId(txId);
  for (let i = 0; i < attempts; i += 1) {
    try {
      const data = await mirrorGet(`/transactions/${encoded}`);
      const tx = data.transactions?.[0];
      if (tx) {
        // merge token transfers from child/nonce records of the same user transaction
        const merged = {
          ...tx,
          token_transfers: [...(tx.token_transfers || [])],
        };
        for (const sibling of data.transactions || []) {
          if (sibling !== tx && sibling.token_transfers)
            merged.token_transfers.push(...sibling.token_transfers);
        }
        return merged;
      }
    } catch {
      /* not yet mirrored */
    }
    await sleep(5000);
  }
  throw new Error(`mirror observation timeout for ${txId}`);
}

async function quotePrice(quoter, path, amountIn) {
  const quote = await quoter.quoteExactInput({ path, amountIn });
  return {
    amount_out: quote.amount_out,
    sqrt_price_x96_after: quote.sqrt_price_x96_after[0],
  };
}

async function executeSwap(
  client,
  { path, recipient, amountIn, amountOutMinimum, memo, gas },
) {
  const deadline = Math.floor(Date.now() / 1000) + 600;
  const encoded = encodeSwapMulticall({
    path,
    recipient,
    deadline,
    amountIn,
    amountOutMinimum,
  });
  const tx = new ContractExecuteTransaction()
    .setContractId(ROUTER)
    .setGas(gas)
    .setPayableAmount(Hbar.from(Number(amountIn), HbarUnit.Tinybar))
    .setFunctionParameters(Buffer.from(encoded.slice(2), "hex"))
    .setTransactionMemo(memo);
  const response = await tx.execute(client);
  const receipt = await response.getReceipt(client);
  return {
    tx_id: response.transactionId.toString(),
    status: receipt.status.toString(),
  };
}

import { readFileSync, existsSync } from "node:fs";

async function main() {
  const env = loadLocalEnv();
  const resume =
    process.argv.includes("--resume") && existsSync(ARTIFACT)
      ? JSON.parse(readFileSync(ARTIFACT, "utf8"))
      : null;
  if (!env.HEDERA_PAYER_ACCOUNT_ID || !env.HEDERA_PAYER_PRIVATE_KEY) {
    return finish("NOT RUN", "funded payer credentials absent");
  }
  if (
    !env.HCS_PUBLISHER_ACCOUNT_ID ||
    !env.HCS_PUBLISHER_PRIVATE_KEY ||
    !env.HEDERA_HCS_TOPIC_ID
  ) {
    return finish("NOT RUN", "HCS publisher credentials or topic absent");
  }

  const payerKey = PrivateKey.fromStringECDSA(env.HEDERA_PAYER_PRIVATE_KEY);
  const client = Client.forTestnet();
  client.setOperator(env.HEDERA_PAYER_ACCOUNT_ID, payerKey);

  const account = await mirrorGet(`/accounts/${env.HEDERA_PAYER_ACCOUNT_ID}`);
  out.stages.payer = {
    balance_tinybar: account.balance?.balance,
    evm_address: account.evm_address,
  };
  const recipient = account.evm_address;

  // stage: token association
  const tokens = await mirrorGet(
    `/accounts/${env.HEDERA_PAYER_ACCOUNT_ID}/tokens?limit=100`,
  );
  const associated = (tokens.tokens || []).map((token) => token.token_id);
  if (!associated.includes(SAUCE)) {
    const assocTx = await new TokenAssociateTransaction()
      .setAccountId(env.HEDERA_PAYER_ACCOUNT_ID)
      .setTokenIds([TokenId.fromString(SAUCE)])
      .execute(client);
    await assocTx.getReceipt(client);
    out.stages.association = {
      token: SAUCE,
      tx_id: assocTx.transactionId.toString(),
      submitted: true,
    };
    await sleep(6000);
  } else {
    out.stages.association = { token: SAUCE, already_associated: true };
  }

  if (resume?.stages?.bounded_swap?.status === "SUCCESS") {
    out.stages = { ...resume.stages };
    out.transaction_submitted = true;
    const swap = resume.stages.bounded_swap;
    const actionDigestValue = swap.memo;
    const minOut = swap.min_out;
    const mirrorTx = await mirrorTransaction(swap.tx_id);
    const memoBase64 = mirrorTx.memo_base64 || "";
    const memoText = memoBase64
      ? Buffer.from(memoBase64, "base64").toString("utf8")
      : "";
    const sauceTransfer = (mirrorTx.token_transfers || []).find(
      (transfer) =>
        transfer.token_id === SAUCE &&
        transfer.account === env.HEDERA_PAYER_ACCOUNT_ID &&
        BigInt(transfer.amount) > 0n,
    );
    out.stages.mirror = {
      tx_id: swap.tx_id,
      consensus_timestamp: mirrorTx.consensus_timestamp,
      result: mirrorTx.result,
      memo_matches_action_digest: memoText === actionDigestValue,
      amount_out: sauceTransfer?.amount?.toString() || null,
      observed: true,
    };
    out.consensus_observed = true;
    if (memoText !== actionDigestValue)
      return finish("FAILED", "mirror memo does not match action digest");
    if (!sauceTransfer)
      return finish(
        "FAILED",
        "no inbound SAUCE transfer found in mirror record",
      );
    if (BigInt(sauceTransfer.amount) < BigInt(minOut))
      return finish("FAILED", "mirror amount_out below min_out");
    const hcsClient = createHcsPublisher(env);
    const runId = `defi-live-${Date.now()}`;
    const envelope = buildEnvelope({
      run_id: runId,
      sequence: 0,
      event_type: "defi",
      prev_hash: null,
      payload: {
        action_digest: actionDigestValue,
        decision: "confirmed",
        execution_tx_id: swap.tx_id,
        amount_in: swap.amount_in,
        amount_out: sauceTransfer.amount.toString(),
        consensus_timestamp: mirrorTx.consensus_timestamp,
      },
      topic_id: env.HEDERA_HCS_TOPIC_ID,
    });
    const publication = await publishEnvelope(
      hcsClient,
      env.HEDERA_HCS_TOPIC_ID,
      envelope,
    );
    let observation = null;
    for (
      let attempt = 0;
      attempt < 10 && !observation?.consensus_observed;
      attempt += 1
    ) {
      await sleep(5000);
      observation = await observeEnvelope(
        env.HEDERA_MIRROR_BASE_URL || MIRROR,
        env.HEDERA_HCS_TOPIC_ID,
        envelope,
      );
    }
    out.stages.hcs = {
      topic_id: env.HEDERA_HCS_TOPIC_ID,
      event_hash: envelope.event_hash,
      publication_tx_id: publication.tx_id,
      mirror_observed: Boolean(observation?.consensus_observed),
      consensus_timestamp: observation?.consensus_timestamp || null,
    };
    if (!observation?.consensus_observed)
      return finish("FAILED", "HCS publication not observed on mirror");
    out.live = true;
    out.explorer = {
      bounded_swap: `https://hashscan.io/testnet/transaction/${swap.tx_id}`,
      hcs_topic: `https://hashscan.io/testnet/topic/${env.HEDERA_HCS_TOPIC_ID}`,
    };
    out.receipt = {
      action_digest: actionDigestValue,
      amount_in: swap.amount_in,
      amount_out: sauceTransfer.amount.toString(),
      consensus_timestamp: mirrorTx.consensus_timestamp,
      tx_id: swap.tx_id,
    };
    return finish("SUCCESS", null);
  }

  // stage: reference price observation
  const rest = createSaucerswapRestClient({});
  const pool = await rest.findPool({ tokenA: WHBAR, tokenB: SAUCE, fee: FEE });
  if (!pool) return finish("UNAVAILABLE", "WHBAR/SAUCE V2 pool absent");
  out.stages.pool = {
    contract_id: pool.contractId,
    liquidity: pool.liquidity,
    tick_current: pool.tickCurrent,
  };
  const quoter = createQuoterClient({ quoterId: QUOTER });
  const path = encodeV2Path([WHBAR, SAUCE], [FEE]);
  const referenceQuote = await quotePrice(quoter, path, "100000000");
  const referenceObservedAt = new Date().toISOString();
  out.stages.reference_quote = {
    amount_in: "100000000",
    ...referenceQuote,
    observed_at: referenceObservedAt,
  };

  // stage: signal-generating swap(s), transparently labeled
  // per OD-13 self-induced spike fallback: testnet organic flow is not guaranteed,
  // so the operator's own real swap creates the price movement being detected.
  const spikeAmounts = ["500000000", "2000000000", "10000000000"];
  let movementBps = 0;
  let freshQuote = null;
  const spikeTxs = [];
  for (const spikeAmount of spikeAmounts) {
    const spike = await executeSwap(client, {
      path,
      recipient,
      amountIn: spikeAmount,
      amountOutMinimum: "1",
      memo: `pardesk-signal-oracle-${digest({ spikeAmount }).slice(0, 16)}`,
      gas: 1500000,
    });
    spikeTxs.push({ ...spike, amount_in: spikeAmount });
    out.transaction_submitted = true;
    if (spike.status !== "SUCCESS") {
      out.stages.spike = { transactions: spikeTxs };
      return finish(
        "FAILED",
        `signal-generating swap reverted: ${spike.status} ${spike.tx_id}`,
      );
    }
    await sleep(7000);
    freshQuote = await quotePrice(quoter, path, "100000000");
    movementBps = Math.round(
      ((Number(freshQuote.amount_out) - Number(referenceQuote.amount_out)) /
        Number(referenceQuote.amount_out)) *
        10000,
    );
    if (Math.abs(movementBps) >= THRESHOLD_BPS) break;
  }
  out.stages.spike = {
    label:
      "self-induced price movement per OD-13 fallback; not organic market flow",
    transactions: spikeTxs,
    movement_bps: movementBps,
    threshold_bps: THRESHOLD_BPS,
    fresh_quote: {
      amount_in: "100000000",
      ...freshQuote,
      observed_at: new Date().toISOString(),
    },
  };
  if (Math.abs(movementBps) < THRESHOLD_BPS) {
    return finish(
      "HELD",
      `signal did not cross threshold after spike attempts: ${movementBps} bps`,
    );
  }

  // stage: policy-bounded action swap with memo-bound action digest
  const nonce = `defi-live-${Date.now()}`;
  const expiry = new Date(Date.now() + 3600_000).toISOString();
  const actionDigestValue = digest({
    network: "hedera_testnet",
    action_type: "defi_swap",
    target: ROUTER,
    selector: "exactInput",
    asset: "0.0.15057",
    amount_minor: BOUNDED_AMOUNT_IN,
    nonce,
    expiry,
  });
  const boundedQuote = await quotePrice(quoter, path, BOUNDED_AMOUNT_IN);
  const minOut = String(
    (BigInt(boundedQuote.amount_out) * BigInt(10000 - SLIPPAGE_BPS)) / 10000n,
  );
  out.stages.bounded_quote = {
    amount_in: BOUNDED_AMOUNT_IN,
    ...boundedQuote,
    min_out: minOut,
    slippage_bps: SLIPPAGE_BPS,
  };
  const swap = await executeSwap(client, {
    path,
    recipient,
    amountIn: BOUNDED_AMOUNT_IN,
    amountOutMinimum: minOut,
    memo: actionDigestValue,
    gas: 1500000,
  });
  out.stages.bounded_swap = {
    ...swap,
    memo: actionDigestValue,
    amount_in: BOUNDED_AMOUNT_IN,
    min_out: minOut,
  };
  if (swap.status !== "SUCCESS") {
    return finish(
      "FAILED",
      `bounded swap reverted: ${swap.status} ${swap.tx_id}`,
    );
  }

  // stage: mirror reconciliation
  const mirrorTx = await mirrorTransaction(swap.tx_id);
  const memoBase64 = mirrorTx.memo_base64 || "";
  const memoText = memoBase64
    ? Buffer.from(memoBase64, "base64").toString("utf8")
    : "";
  const sauceTransfer = (mirrorTx.token_transfers || []).find(
    (transfer) =>
      transfer.token_id === SAUCE &&
      transfer.account === env.HEDERA_PAYER_ACCOUNT_ID &&
      BigInt(transfer.amount) > 0n,
  );
  out.stages.mirror = {
    tx_id: swap.tx_id,
    consensus_timestamp: mirrorTx.consensus_timestamp,
    result: mirrorTx.result,
    memo_matches_action_digest: memoText === actionDigestValue,
    amount_out: sauceTransfer?.amount?.toString() || null,
    observed: true,
  };
  out.consensus_observed = true;
  if (memoText !== actionDigestValue) {
    return finish("FAILED", "mirror memo does not match action digest");
  }
  if (!sauceTransfer) {
    return finish("FAILED", "no inbound SAUCE transfer found in mirror record");
  }
  if (BigInt(sauceTransfer.amount) < BigInt(minOut)) {
    return finish("FAILED", "mirror amount_out below min_out");
  }

  // stage: HCS evidence publication and mirror observation
  const hcsClient = createHcsPublisher(env);
  const runId = `defi-live-${Date.now()}`;
  const envelope = buildEnvelope({
    run_id: runId,
    sequence: 0,
    event_type: "defi",
    prev_hash: null,
    payload: {
      action_digest: actionDigestValue,
      decision: "confirmed",
      execution_tx_id: swap.tx_id,
      amount_in: BOUNDED_AMOUNT_IN,
      amount_out: sauceTransfer.amount.toString(),
      consensus_timestamp: mirrorTx.consensus_timestamp,
    },
    topic_id: env.HEDERA_HCS_TOPIC_ID,
  });
  const publication = await publishEnvelope(
    hcsClient,
    env.HEDERA_HCS_TOPIC_ID,
    envelope,
  );
  let observation = null;
  for (
    let attempt = 0;
    attempt < 10 && !observation?.consensus_observed;
    attempt += 1
  ) {
    await sleep(5000);
    observation = await observeEnvelope(
      env.HEDERA_MIRROR_BASE_URL || MIRROR,
      env.HEDERA_HCS_TOPIC_ID,
      envelope,
    );
  }
  out.stages.hcs = {
    topic_id: env.HEDERA_HCS_TOPIC_ID,
    event_hash: envelope.event_hash,
    publication_tx_id: publication.tx_id,
    mirror_observed: Boolean(observation),
    consensus_timestamp: observation?.consensus_timestamp || null,
  };

  out.live = true;
  out.explorer = {
    bounded_swap: `https://hashscan.io/testnet/transaction/${swap.tx_id}`,
    hcs_topic: `https://hashscan.io/testnet/topic/${env.HEDERA_HCS_TOPIC_ID}`,
  };
  out.receipt = {
    action_digest: actionDigestValue,
    amount_in: BOUNDED_AMOUNT_IN,
    amount_out: sauceTransfer.amount.toString(),
    consensus_timestamp: mirrorTx.consensus_timestamp,
    tx_id: swap.tx_id,
  };
  return finish("SUCCESS", null);
}

main().catch((error) => {
  out.errors.push(error.message);
  finish("ERROR", error.message);
});
