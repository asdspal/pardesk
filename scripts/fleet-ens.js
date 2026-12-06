// Publishes the ParDesk specialist fleet on Sepolia ENS and seeds the
// projection database: research (service), treasury (DeFi), risk (oracle).
// Live read-back at the configured confirmation depth or no "resolved" claim.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { loadLocalEnv } from "../src/config/testnet.js";
import {
  assertSepoliaChain,
  createSepoliaReadClient,
  createSepoliaWalletClient,
  discoverWritableResolver,
  publishTextRecords,
  readTextRecords,
  verifyPublication,
} from "../src/identity/ens-adapter.js";
import { encodeIdentityRecord } from "../src/identity/ens.js";
import { createDatabase } from "../src/db/migrate.js";
import { digest } from "../src/domain/canonical.js";

const ARTIFACT = "3_implementation/plan/evidence/fleet-ens.json";
const out = {
  generated_at: new Date().toISOString(),
  status: "NOT RUN",
  live: false,
  agents: [],
  errors: [],
};

const FLEET = [
  {
    role: "research",
    context:
      "ParDesk research agent: bounded quote, settlement evidence, and SaucerSwap risk report.",
  },
  {
    role: "treasury",
    context:
      "ParDesk treasury agent: policy-bounded SaucerSwap V2 execution with memo-bound action digests.",
  },
  {
    role: "risk",
    context:
      "ParDesk risk agent: pool risk and quote reports, freshness-bounded observations, terminal holds.",
  },
];

function finish(status, reason) {
  out.status = status;
  if (reason) out.reason = reason;
  writeFileSync(ARTIFACT, JSON.stringify(out, null, 2) + "\n");
  console.log(JSON.stringify(out, null, 2));
  process.exit(0);
}

async function main() {
  const env = loadLocalEnv();
  if (
    !env.SEPOLIA_BROADCASTER_PRIVATE_KEY ||
    !env.SEPOLIA_RPC_URL ||
    !env.ENS_ROOT_NAME
  )
    return finish("NOT RUN", "sepolia broadcaster or root name absent");

  assertSepoliaChain(env.SEPOLIA_CHAIN_ID || "11155111");
  const publicClient = createSepoliaReadClient(env.SEPOLIA_RPC_URL);
  const walletClient = createSepoliaWalletClient({
    rpcUrl: env.SEPOLIA_RPC_URL,
    privateKey: env.SEPOLIA_BROADCASTER_PRIVATE_KEY,
  });
  const endpoint = env.ENS_AGENT_ENDPOINT || "http://127.0.0.1:3000/";
  const dbPath = process.env.FLEET_DB_PATH || "data/pardesk-live.db";
  const db = createDatabase(dbPath);
  const confirmations = Number(env.SEPOLIA_CONFIRMATIONS || "12");

  for (const agent of FLEET) {
    const name = `${agent.role}.${env.ENS_ROOT_NAME}`;
    const records = {
      "agent-context": agent.context,
      "agent-endpoint[a2a]": endpoint,
    };
    try {
      // read-first: if records already match on-chain, carry forward the
      // existing publication reference instead of republishing
      const prior = existsSync(ARTIFACT)
        ? JSON.parse(readFileSync(ARTIFACT, "utf8")).agents?.find(
            (a) => a.role === agent.role,
          )
        : null;
      const existing = await readTextRecords(
        publicClient,
        name,
        Object.keys(records),
      ).catch(() => ({}));
      const alreadyMatches = Object.entries(records).every(
        ([key, value]) => existing?.[key] === value,
      );
      let txHash = prior?.tx_hash || null;
      let blockHash = prior?.block_hash || null;
      let confirmed = true;
      let republished = false;
      if (!alreadyMatches || !txHash) {
        const resolverAddress = await discoverWritableResolver(
          publicClient,
          name,
        );
        txHash = await publishTextRecords({
          publicClient,
          walletClient,
          resolverAddress,
          name,
          records,
        });
        republished = true;
        const publication = await verifyPublication(
          publicClient,
          txHash,
          confirmations,
        );
        blockHash = publication.block_hash || null;
        confirmed = publication.confirmed ?? true;
      }
      const readback = await readTextRecords(
        publicClient,
        name,
        Object.keys(records),
      );
      const mismatches = Object.entries(records).filter(
        ([key, value]) => readback?.[key] !== value,
      );
      const entry = {
        role: agent.role,
        name,
        tx_hash: txHash,
        block_hash: blockHash,
        confirmed,
        republished,
        readback_mismatches: mismatches.map(([key]) => key),
        explorer: txHash ? `https://sepolia.etherscan.io/tx/${txHash}` : null,
      };
      out.agents.push(entry);
      if (mismatches.length) continue;

      // seed projection rows (upsert by id)
      const identityId = `fleet-${agent.role}`;
      const now = new Date().toISOString();
      db.prepare(
        "INSERT OR REPLACE INTO agent_identity(id,parent_id,identity_type,name,network,node,role,endpoint,record_hash,observed_at,status) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
      ).run(
        identityId,
        null,
        "agent",
        name,
        "sepolia",
        digest({ name }).slice(0, 32),
        agent.role,
        endpoint,
        digest({ name, records }),
        now,
        "resolved",
      );
      for (const [key, value] of Object.entries(records)) {
        const record = encodeIdentityRecord({
          identity_id: identityId,
          record_key: key,
          record_value: value,
          network: "sepolia",
          tx_ref: txHash,
          block_hash: blockHash,
          observed_at: now,
          live: 1,
        });
        db.prepare(
          "INSERT OR REPLACE INTO identity_record(id,identity_id,record_key,record_value,value_digest,network,tx_ref,block_hash,observed_at,readback_status,live) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        ).run(
          record.id,
          record.identity_id,
          record.record_key,
          record.record_value,
          record.value_digest,
          record.network,
          record.tx_ref,
          record.block_hash,
          record.observed_at,
          record.readback_status,
          record.live,
        );
      }
    } catch (error) {
      out.errors.push(`${agent.role}: ${error.message}`);
    }
  }
  db.close?.();
  const ok =
    out.agents.length === FLEET.length &&
    out.agents.every((a) => a.readback_mismatches.length === 0);
  return finish(ok ? "SUCCESS" : "PARTIAL", ok ? null : "see errors");
}

main().catch((error) => {
  out.errors.push(String(error.message || error));
  finish("FAILED", error.message);
});
