import { describe, expect, it } from "vitest";
import { buildEnvelope, verifyHcsChain } from "../src/evidence/hcs.js";

function event(run, sequence, prev, payload, overrides = {}) {
  const envelope = buildEnvelope({
    run_id: run,
    sequence,
    event_type: "startup_config",
    prev_hash: prev,
    payload,
    topic_id: "0.0.1",
    tx_id: `tx${sequence}`,
    observed_at: "2026-01-01T00:00:00Z",
    state: "observed",
  });
  return { ...envelope, run_id: run, ...overrides };
}

describe("HCS envelope chain", () => {
  it("verifies a multi-event hash-linked observed chain", () => {
    const first = event("run", 0, null, { config: 1 });
    const second = event("run", 1, first.event_hash, { decision: "hold" });
    expect(verifyHcsChain([first, second])).toEqual({ ok: true, events: 2 });
  });

  it("detects altered payloads and broken linkage", () => {
    const first = event("run", 0, null, { config: 1 });
    const altered = { ...first, payload_json: '{"config":2}' };
    expect(() => verifyHcsChain([altered])).toThrowError(/payload digest/);
    const bad = event("run", 1, "0".repeat(64), { decision: "hold" });
    expect(() => verifyHcsChain([first, bad])).toThrowError(/broken chain/);
  });

  it("detects a reset that does not restart at sequence zero", () => {
    const first = event("run", 0, null, { config: 1 });
    const reset = event("reset-run", 4, null, { reset: true });
    expect(() => verifyHcsChain([first, reset])).toThrowError(/chain start/);
  });
});

describe("HCS public message and observer adapter", () => {
  it("publishes only digest-bearing public envelope fields", async () => {
    const { serializeHcsMessage, parseHcsMessage } =
      await import("../src/evidence/hcs.js");
    const envelope = buildEnvelope({
      run_id: "run",
      sequence: 0,
      event_type: "startup_config",
      payload: { secret_private_body: "must-stay-local", config_digest: "abc" },
      topic_id: "0.0.1",
    });
    const serialized = serializeHcsMessage(envelope);
    expect(serialized).not.toContain("payload_json");
    expect(serialized).not.toContain("must-stay-local");
    expect(parseHcsMessage(serialized)).toMatchObject({
      event_hash: envelope.event_hash,
      payload_digest: envelope.payload_digest,
      sequence_number: 0,
    });
  });

  it("accepts a valid reset as a new run starting at zero", () => {
    const first = event("run", 0, null, { config: 1 });
    const reset = event("reset-run", 0, null, { reset: true });
    expect(verifyHcsChain([first, reset])).toEqual({ ok: true, events: 2 });
  });

  it("matches mirror observations by event hash rather than treating submission as consensus", async () => {
    const { observeEnvelope } = await import("../src/evidence/hcs-adapter.js");
    const { serializeHcsMessage } = await import("../src/evidence/hcs.js");
    const envelope = buildEnvelope({
      run_id: "run",
      sequence: 0,
      event_type: "startup_config",
      payload: { config: 1 },
      topic_id: "0.0.1",
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({
        messages: [
          {
            sequence_number: 77,
            consensus_timestamp: "1710000000.000000001",
            message: Buffer.from(
              serializeHcsMessage(envelope),
              "utf8",
            ).toString("base64"),
          },
        ],
        links: {},
      }),
    });
    try {
      const observed = await observeEnvelope(
        "https://mirror.test",
        "0.0.1",
        envelope,
      );
      expect(observed).toMatchObject({
        state: "observed",
        consensus_observed: true,
        mirror_sequence_number: 77,
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("SQLite HCS outbox observer", () => {
  it("keeps events pending until mirror observation and then transitions them atomically", async () => {
    const { createDatabase } = await import("../src/db/migrate.js");
    const { observeOutboxEvent, listPendingOutbox } =
      await import("../src/evidence/outbox.js");
    const { serializeHcsMessage } = await import("../src/evidence/hcs.js");
    const db = createDatabase(":memory:");
    db.prepare(
      "INSERT INTO demo_run(id,environment,reset_marker,live_mock_map_json,created_at) VALUES ('run','integration','reset','{}','2026-01-01T00:00:00Z')",
    ).run();
    const envelope = buildEnvelope({
      run_id: "run",
      sequence: 0,
      event_type: "startup_config",
      payload: { config: 1 },
      topic_id: "0.0.1",
      tx_id: "0.0.1@1710000000.000000000",
    });
    db.prepare(
      `INSERT INTO audit_event(id,run_id,envelope_version,event_type,event_hash,topic_id,sequence_number,prev_hash,tx_id,payload_json,payload_digest,subject_digest,observed_at,state)
       VALUES ('event','run',?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      envelope.envelope_version,
      envelope.event_type,
      envelope.event_hash,
      envelope.topic_id,
      envelope.sequence_number,
      envelope.prev_hash,
      envelope.tx_id,
      envelope.payload_json,
      envelope.payload_digest,
      null,
      null,
      "pending",
    );
    expect(listPendingOutbox(db, "run")).toHaveLength(1);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({
        messages: [
          {
            sequence_number: 99,
            consensus_timestamp: "1710000000.000000001",
            message: Buffer.from(
              serializeHcsMessage(envelope),
              "utf8",
            ).toString("base64"),
          },
        ],
        links: {},
      }),
    });
    try {
      const result = await observeOutboxEvent(
        db,
        listPendingOutbox(db, "run")[0],
        "https://mirror.test",
      );
      expect(result.updated).toBe(true);
      expect(result.event).toMatchObject({
        state: "observed",
        observed_at: "1710000000.000000001",
      });
      expect(listPendingOutbox(db, "run")).toHaveLength(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
