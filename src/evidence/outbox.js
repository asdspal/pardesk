import { transition } from "../domain/transition.js";
import { observeEnvelope } from "./hcs-adapter.js";

export function listPendingOutbox(db, runId = null) {
  if (runId)
    return db
      .prepare(
        "SELECT * FROM audit_event WHERE run_id=? AND state='pending' ORDER BY sequence_number",
      )
      .all(runId);
  return db
    .prepare(
      "SELECT * FROM audit_event WHERE state='pending' ORDER BY run_id, sequence_number",
    )
    .all();
}

export async function observeOutboxEvent(db, event, mirrorBaseUrl) {
  if (!event?.id)
    throw Object.assign(
      new Error("outbox observation requires a persisted audit event row"),
      {
        reasonCode: "HCS_OUTBOX_ROW_REQUIRED",
      },
    );
  const observation = await observeEnvelope(
    mirrorBaseUrl,
    event.topic_id,
    event,
  );
  if (observation.state !== "observed")
    return { event, observation, updated: false };
  const updated = transition(
    db,
    "audit_event",
    event.id,
    "observed",
    {
      tx_id: observation.tx_id || event.tx_id,
      observed_at: observation.consensus_timestamp,
    },
    { runId: event.run_id },
  );
  return { event: updated, observation, updated: true };
}
