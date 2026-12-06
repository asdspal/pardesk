import { loadLocalEnv, validateTestnetConfig } from "../src/config/testnet.js";
import {
  assertSepoliaChain,
  createSepoliaReadClient,
  createSepoliaWalletClient,
  discoverWritableResolver,
  publishTextRecords,
  readTextRecords,
  verifyPublication,
} from "../src/identity/ens-adapter.js";

const env = loadLocalEnv();
const config = validateTestnetConfig(env);
const output = {
  status: "NOT RUN",
  reason:
    "Sepolia broadcaster credentials absent; no ENS write or live read-back claimed",
  live: false,
  transaction_submitted: false,
  secret_values_logged: false,
  errors: [...config.errors],
  warnings: [...config.warnings],
};

function readyForEns() {
  return (
    config.ok &&
    env.SEPOLIA_BROADCASTER_ACCOUNT_ID &&
    env.SEPOLIA_BROADCASTER_PRIVATE_KEY &&
    env.SEPOLIA_RPC_URL &&
    !env.SEPOLIA_RPC_URL.includes("example.invalid") &&
    env.ENS_ROOT_NAME
  );
}

if (readyForEns()) {
  try {
    assertSepoliaChain(env.SEPOLIA_CHAIN_ID || "11155111");
    const publicClient = createSepoliaReadClient(env.SEPOLIA_RPC_URL);
    const walletClient = createSepoliaWalletClient({
      rpcUrl: env.SEPOLIA_RPC_URL,
      privateKey: env.SEPOLIA_BROADCASTER_PRIVATE_KEY,
    });
    const agentName = env.ENS_AGENT_NAME || `research.${env.ENS_ROOT_NAME}`;
    const identities = [
      {
        kind: "root",
        name: env.ENS_ROOT_NAME,
        records: {
          "agent-context":
            env.ENS_ROOT_CONTEXT ||
            "ParDesk testnet root identity. Agent-specific discovery records are published on research subnames.",
        },
      },
      {
        kind: "agent",
        name: agentName,
        records: {
          "agent-context":
            env.ENS_AGENT_CONTEXT ||
            "ParDesk testnet research agent: bounded quote, settlement evidence, and SaucerSwap risk report.",
          "agent-endpoint[a2a]":
            env.ENS_AGENT_ENDPOINT || "http://127.0.0.1:3000/",
        },
      },
    ];
    const broadcasterAddress = walletClient.account.address;
    if (
      broadcasterAddress.toLowerCase() !==
      env.SEPOLIA_BROADCASTER_ACCOUNT_ID.toLowerCase()
    ) {
      const error = new Error(
        "Sepolia broadcaster private key does not control the configured account",
      );
      error.reasonCode = "SEPOLIA_BROADCASTER_ACCOUNT_MISMATCH";
      throw error;
    }
    output.identities = [];
    let allConfirmed = true;
    for (const identity of identities) {
      const resolverAddress = await discoverWritableResolver(
        publicClient,
        identity.name,
      );
      const txHash = await publishTextRecords({
        publicClient,
        walletClient,
        resolverAddress,
        name: identity.name,
        records: identity.records,
      });
      output.transaction_submitted = true;
      const publication = await verifyPublication(
        publicClient,
        txHash,
        Number(env.SEPOLIA_CONFIRMATIONS || "2"),
      );
      const readback = await readTextRecords(
        publicClient,
        identity.name,
        Object.keys(identity.records),
      );
      const mismatches = Object.entries(identity.records).filter(
        ([key, value]) => readback[key] !== value,
      );
      if (mismatches.length)
        output.errors.push(`ENS_READBACK_MISMATCH:${identity.kind}`);
      allConfirmed &&= publication.confirmed;
      output.identities.push({
        kind: identity.kind,
        name: identity.name,
        resolver: resolverAddress,
        publication,
        readback,
        mismatched_keys: mismatches.map(([key]) => key),
      });
    }
    if (!output.errors.length) {
      output.status = allConfirmed ? "READY" : "PENDING";
      output.reason = allConfirmed
        ? null
        : "ENS publication observed but required confirmations are not yet reached";
      output.live = allConfirmed;
    }
  } catch (error) {
    output.status = "FAIL";
    output.reason = error.message;
    output.errors.push(error.reasonCode || "ENS_PROBE_FAILED");
  }
}

console.log(JSON.stringify(output, null, 2));
process.exit(output.errors.length ? 1 : 0);
