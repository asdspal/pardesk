import { digest, canonicalJson } from "../domain/canonical.js";

export function buildEnvelope({
  run_id,
  sequence,
  event_type,
  prev_hash = null,
  payload,
  topic_id,
  tx_id = null,
  observed_at = null,
  state = "pending",
}) {
  const payload_digest = digest(payload);
  const preimage = {
    version: 1,
    run_id,
    sequence,
    event_type,
    prev_hash,
    payload_digest,
  };
  return {
    envelope_version: 1,
    run_id,
    event_type,
    event_hash: digest(preimage),
    topic_id,
    sequence_number: sequence,
    prev_hash,
    tx_id,
    payload_json: canonicalJson(payload),
    payload_digest,
    state,
    observed_at,
  };
}

export function publicHcsMessage(envelope) {
  const message = {
    envelope_version: envelope.envelope_version,
    event_hash: envelope.event_hash,
    event_type: envelope.event_type,
    payload_digest: envelope.payload_digest,
    prev_hash: envelope.prev_hash,
    run_id: envelope.run_id,
    sequence_number: envelope.sequence_number,
  };
  if (envelope.subject_digest) message.subject_digest = envelope.subject_digest;
  return message;
}

export function serializeHcsMessage(envelope) {
  const serialized = canonicalJson(publicHcsMessage(envelope));
  if (Buffer.byteLength(serialized, "utf8") > 1024)
    throw Object.assign(new Error("HCS public envelope exceeds 1024 bytes"), {
      reasonCode: "HCS_ENVELOPE_TOO_LARGE",
    });
  if (serialized.includes("payload_json"))
    throw Object.assign(
      new Error("private payload JSON must not be published to HCS"),
      {
        reasonCode: "HCS_PRIVATE_PAYLOAD_FORBIDDEN",
      },
    );
  return serialized;
}

export function parseHcsMessage(text) {
  const message = JSON.parse(text);
  const required = [
    "envelope_version",
    "event_hash",
    "event_type",
    "payload_digest",
    "run_id",
    "sequence_number",
  ];
  for (const key of required) {
    if (message[key] === undefined || message[key] === null)
      throw Object.assign(new Error(`HCS message missing ${key}`), {
        reasonCode: "HCS_MESSAGE_MALFORMED",
      });
  }
  if (message.payload_json !== undefined)
    throw Object.assign(
      new Error("HCS message contains private payload JSON"),
      {
        reasonCode: "HCS_PRIVATE_PAYLOAD_FORBIDDEN",
      },
    );
  return message;
}

export function decodeMirrorMessage(base64) {
  return parseHcsMessage(Buffer.from(base64, "base64").toString("utf8"));
}

export function observedEnvelopeMatches(envelope, observed) {
  return (
    observed.event_hash === envelope.event_hash &&
    observed.payload_digest === envelope.payload_digest &&
    observed.run_id === envelope.run_id &&
    observed.sequence_number === envelope.sequence_number &&
    observed.prev_hash === envelope.prev_hash &&
    observed.event_type === envelope.event_type
  );
}

export function verifyHcsChain(events) {
  const previous = new Map();
  for (const event of events) {
    const rebuilt = buildEnvelope({
      run_id: event.run_id,
      sequence: event.sequence_number,
      event_type: event.event_type,
      prev_hash: event.prev_hash,
      payload: JSON.parse(event.payload_json),
      topic_id: event.topic_id,
    });
    if (rebuilt.payload_digest !== event.payload_digest)
      throw Object.assign(new Error("payload digest mismatch"), {
        reasonCode: "HCS_PAYLOAD_DIGEST_MISMATCH",
      });
    if (rebuilt.event_hash !== event.event_hash)
      throw Object.assign(new Error("event hash mismatch"), {
        reasonCode: "HCS_EVENT_HASH_MISMATCH",
      });
    const prior = previous.get(event.run_id);
    if (!prior && (event.sequence_number !== 0 || event.prev_hash !== null))
      throw Object.assign(new Error("bad chain start"), {
        reasonCode: "HCS_CHAIN_START_INVALID",
      });
    if (
      prior &&
      (event.sequence_number !== prior.sequence_number + 1 ||
        event.prev_hash !== prior.event_hash)
    )
      throw Object.assign(new Error("broken chain link"), {
        reasonCode: "HCS_CHAIN_LINK_MISMATCH",
      });
    previous.set(event.run_id, event);
  }
  return { ok: true, events: events.length };
}
