import {
  createHcsPublisher,
  observeEnvelope,
  publishEnvelope,
} from "../src/evidence/hcs-adapter.js";
import { buildEnvelope } from "../src/evidence/hcs.js";
import { loadLocalEnv, validateTestnetConfig } from "../src/config/testnet.js";
import { sha256Hex } from "../src/domain/canonical.js";

const env = loadLocalEnv();
const config = validateTestnetConfig(env);
const output = {
  status: "NOT RUN",
  reason:
    "HCS publisher credentials or topic absent; submission is not consensus",
  live: false,
  transaction_submitted: false,
  consensus_observed: false,
  secret_values_logged: false,
  errors: [...config.errors],
  warnings: [...config.warnings],
};

function ready() {
  return (
    config.ok &&
    env.HCS_PUBLISHER_ACCOUNT_ID &&
    env.HCS_PUBLISHER_PRIVATE_KEY &&
    env.HEDERA_HCS_TOPIC_ID &&
    (env.HEDERA_MIRROR_BASE_URL || env.HEDERA_MIRROR_URL)
  );
}

if (ready()) {
  try {
    const client = createHcsPublisher(env);
    const runId = `hcs-probe-${Date.now()}`;
    const envelope = buildEnvelope({
      run_id: runId,
      sequence: 0,
      event_type: "startup_config",
      payload: {
        probe: true,
        config_sha256: sha256Hex("pardesk-m2-hcs-probe"),
        private_payload_included: false,
      },
      topic_id: env.HEDERA_HCS_TOPIC_ID,
    });
    const publication = await publishEnvelope(
      client,
      env.HEDERA_HCS_TOPIC_ID,
      envelope,
    );
    output.transaction_submitted = true;
    output.publication = publication;
    const mirror = env.HEDERA_MIRROR_BASE_URL || env.HEDERA_MIRROR_URL;
    let observation = { state: "pending" };
    for (
      let attempt = 0;
      attempt < 12 && observation.state !== "observed";
      attempt += 1
    ) {
      await new Promise((resolve) => setTimeout(resolve, 5000));
      observation = await observeEnvelope(
        mirror,
        env.HEDERA_HCS_TOPIC_ID,
        envelope,
      );
    }
    output.observation =
      observation.state === "observed"
        ? {
            state: observation.state,
            consensus_timestamp: observation.consensus_timestamp,
            mirror_sequence_number: observation.mirror_sequence_number,
          }
        : observation;
    output.consensus_observed = observation.state === "observed";
    output.live = output.consensus_observed;
    output.status = output.consensus_observed ? "READY" : "PENDING";
    output.reason = output.consensus_observed
      ? null
      : "submitted to HCS but mirror observation is still pending; not treated as consensus";
  } catch (error) {
    output.status = "FAIL";
    output.reason = error.message;
    output.errors.push(error.reasonCode || "HCS_PROBE_FAILED");
  }
}

console.log(JSON.stringify(output, null, 2));
process.exit(output.errors.length ? 1 : 0);
