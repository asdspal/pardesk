import { digest } from "../domain/canonical.js";

export const ALLOWED_RECORD_KEYS = new Set([
  "agent-context",
  "agent-endpoint[a2a]",
  "payment-preference",
]);

export function encodeIdentityRecord({
  identity_id,
  record_key,
  record_value,
  network,
  tx_ref = null,
  block_hash = null,
  observed_at,
  live = 0,
}) {
  if (!ALLOWED_RECORD_KEYS.has(record_key))
    throw Object.assign(new Error("identity record key is not allowlisted"), {
      reasonCode: "IDENTITY_RECORD_KEY_NOT_ALLOWLISTED",
      statusCode: 409,
    });
  const value_digest = digest({ record_key, record_value, network });
  return {
    id: `${identity_id}:${record_key}`,
    identity_id,
    record_key,
    record_value,
    value_digest,
    network,
    tx_ref,
    block_hash,
    observed_at,
    readback_status: live ? "resolved" : "unresolved",
    live,
  };
}

export function projectAgents(db) {
  const identities = db
    .prepare("SELECT * FROM agent_identity ORDER BY id")
    .all();
  const agents = identities.map((identity) => ({
    ...identity,
    records: db
      .prepare(
        "SELECT * FROM identity_record WHERE identity_id=? ORDER BY record_key",
      )
      .all(identity.id),
  }));
  const live =
    agents.length > 0 &&
    agents.every((identity) => identity.status === "resolved") &&
    agents.some((identity) =>
      identity.records.some(
        (record) =>
          record.live === 1 &&
          record.readback_status === "resolved" &&
          record.tx_ref &&
          record.block_hash,
      ),
    );
  return {
    agents,
    observed_at:
      agents
        .map((identity) => identity.observed_at)
        .sort()
        .at(-1) ?? null,
    source_state: agents.length ? (live ? "live" : "stale") : "unavailable",
  };
}
