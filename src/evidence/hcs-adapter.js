import { Client, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";
import {
  decodeMirrorMessage,
  observedEnvelopeMatches,
  serializeHcsMessage,
} from "./hcs.js";

export function createHcsPublisher(env = process.env) {
  if (!env.HCS_PUBLISHER_ACCOUNT_ID || !env.HCS_PUBLISHER_PRIVATE_KEY) {
    const error = new Error(
      "HCS publisher credentials absent; publication is NOT RUN",
    );
    error.reasonCode = "HCS_PUBLISHER_UNAVAILABLE";
    throw error;
  }
  const client = Client.forTestnet();
  client.setOperator(
    env.HCS_PUBLISHER_ACCOUNT_ID,
    env.HCS_PUBLISHER_PRIVATE_KEY,
  );
  return client;
}

export async function publishEnvelope(client, topicId, envelope) {
  if (envelope.topic_id !== topicId) {
    const error = new Error("HCS topic does not match envelope topic binding");
    error.reasonCode = "HCS_TOPIC_MISMATCH";
    throw error;
  }
  const response = await new TopicMessageSubmitTransaction()
    .setTopicId(topicId)
    .setMessage(serializeHcsMessage(envelope))
    .execute(client);
  const receipt = await response.getReceipt(client);
  return {
    tx_id: response.transactionId.toString(),
    status: receipt.status.toString(),
    submission_accepted: receipt.status.toString() === "SUCCESS",
    consensus_observed: false,
    live: true,
  };
}

function mirrorMessageUrl(mirrorBaseUrl, topicId, limit = 100) {
  return `${mirrorBaseUrl}/api/v1/topics/${topicId}/messages?limit=${limit}&order=desc`;
}

export async function observeEnvelope(
  mirrorBaseUrl,
  topicId,
  envelope,
  { pages = 2 } = {},
) {
  let url = mirrorMessageUrl(mirrorBaseUrl, topicId);
  for (let page = 0; page < pages && url; page += 1) {
    const response = await fetch(url);
    if (!response.ok)
      return {
        state: "pending",
        status: response.status,
        consensus_observed: false,
      };
    const body = await response.json();
    for (const row of body.messages || []) {
      let decoded;
      try {
        decoded = decodeMirrorMessage(row.message);
      } catch {
        continue;
      }
      if (observedEnvelopeMatches(envelope, decoded)) {
        return {
          state: "observed",
          consensus_observed: true,
          consensus_timestamp: row.consensus_timestamp,
          mirror_sequence_number: row.sequence_number,
          message: decoded,
        };
      }
    }
    url = body.links?.next
      ? new URL(body.links.next, mirrorBaseUrl).toString()
      : null;
  }
  return { state: "pending", consensus_observed: false };
}

export async function observeTopicMessage(
  mirrorBaseUrl,
  topicId,
  sequenceNumber,
) {
  const response = await fetch(
    `${mirrorBaseUrl}/api/v1/topics/${topicId}/messages/${sequenceNumber}`,
  );
  if (!response.ok) return { state: "pending", status: response.status };
  const message = await response.json();
  return {
    state: "observed",
    consensus_timestamp: message.consensus_timestamp,
    mirror_sequence_number: message.sequence_number,
    message: decodeMirrorMessage(message.message),
  };
}
