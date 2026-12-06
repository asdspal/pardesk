import { describe, expect, it } from "vitest";
import { createDatabase } from "../src/db/migrate.js";
import { encodeIdentityRecord, projectAgents } from "../src/identity/ens.js";

function insertIdentity(db, status = "resolved") {
  db.prepare(
    "INSERT INTO demo_run(id,environment,reset_marker,live_mock_map_json,created_at) VALUES ('r','integration','x','{}','t')",
  ).run();
  db.prepare(
    "INSERT INTO agent_identity(id,parent_id,identity_type,name,network,node,role,endpoint,record_hash,observed_at,status) VALUES ('root',NULL,'root','pardesk.eth','sepolia','node','root',NULL,?,?,?)",
  ).run("0".repeat(64), "2026-01-01T00:00:00Z", status);
  db.prepare(
    "INSERT INTO agent_identity(id,parent_id,identity_type,name,network,node,role,endpoint,record_hash,observed_at,status) VALUES ('agent','root','agent','research.pardesk.eth','sepolia','node2','agent','https://agent.example',?,?,?)",
  ).run("1".repeat(64), "2026-01-01T00:00:00Z", status);
  const record = encodeIdentityRecord({
    identity_id: "agent",
    record_key: "agent-context",
    record_value: "bounded service and DeFi desk",
    network: "sepolia",
    tx_ref: "0xtx",
    block_hash: "0xblock",
    observed_at: "2026-01-01T00:00:00Z",
    live: 1,
  });
  db.prepare(
    "INSERT INTO identity_record(id,identity_id,record_key,record_value,value_digest,network,tx_ref,block_hash,observed_at,readback_status,live) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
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

describe("ENS identity projection", () => {
  it("rejects record keys outside the typed allowlist", () => {
    expect(() =>
      encodeIdentityRecord({
        identity_id: "a",
        record_key: "arbitrary",
        record_value: "x",
        network: "sepolia",
        observed_at: "t",
      }),
    ).toThrowError(/allowlisted/);
  });

  it("projects resolved root/agent records and live read-back evidence", () => {
    const db = createDatabase(":memory:");
    insertIdentity(db);
    const projection = projectAgents(db);
    expect(projection.source_state).toBe("live");
    expect(
      projection.agents.find((x) => x.id === "agent").records[0],
    ).toMatchObject({ readback_status: "resolved", live: 1, tx_ref: "0xtx" });
  });

  it("marks missing identities unavailable rather than live", () => {
    const projection = projectAgents(createDatabase(":memory:"));
    expect(projection).toMatchObject({
      agents: [],
      source_state: "unavailable",
    });
  });
});

describe("ENSv2 write encoding", () => {
  it("encodes allowlisted text records for the DNS-encoded ENSv2 resolver interface", async () => {
    const { encodeSetTextRecord, dnsEncodeName } =
      await import("../src/identity/ens-adapter.js");
    const encoded = encodeSetTextRecord(
      "research.pardesk.eth",
      "agent-endpoint[a2a]",
      "https://agent.example/a2a",
    );
    expect(encoded).toMatch(/^0x/);
    expect(dnsEncodeName("research.pardesk.eth")).toBe(
      "0x087265736561726368077061726465736b0365746800",
    );
  });

  it("rejects malformed endpoint URLs and arbitrary keys before submission", async () => {
    const { encodeSetTextRecord } =
      await import("../src/identity/ens-adapter.js");
    expect(() =>
      encodeSetTextRecord("agent.eth", "agent-endpoint[a2a]", "not-a-url"),
    ).toThrowError(/valid URL/);
    expect(() =>
      encodeSetTextRecord("agent.eth", "owner-note", "x"),
    ).toThrowError(/allowlisted/);
  });
});

it("selects the legacy namehash encoding only for the legacy resolver interface", async () => {
  const {
    ENS_V1_TEXT_WRITE_INTERFACE,
    ENS_V2_TEXT_WRITE_INTERFACE,
    encodeSetTextRecord,
  } = await import("../src/identity/ens-adapter.js");
  const legacy = encodeSetTextRecord(
    "research.pardesk.eth",
    "agent-context",
    "legacy-compatible context",
    ENS_V1_TEXT_WRITE_INTERFACE,
  );
  const v2 = encodeSetTextRecord(
    "research.pardesk.eth",
    "agent-context",
    "legacy-compatible context",
    ENS_V2_TEXT_WRITE_INTERFACE,
  );
  expect(legacy).toMatch(/^0x10f13a8c/);
  expect(v2).not.toBe(legacy);
  expect(() =>
    encodeSetTextRecord(
      "research.pardesk.eth",
      "agent-context",
      "x",
      "0xdeadbeef",
    ),
  ).toThrowError(/unsupported/);
});
