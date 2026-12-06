const TIMELINE = [
  ["request", "pending", "Fixture buyer request is represented locally"],
  ["quote", "pending", "No signed fixture quote in milestone zero"],
  ["policy", "pending", "Policy gate is represented by fixture data only"],
  ["settlement", "unavailable", "No live or mocked settlement in this fixture"],
  ["delivery", "pending", "Result delivery is not yet implemented"],
  ["evidence", "unavailable", "No HCS evidence has been published"],
];

const ZERO_DIGEST = "0".repeat(64);

function jsonObject(text, fallback = {}) {
  try {
    return text ? JSON.parse(text) : fallback;
  } catch {
    return fallback;
  }
}

function fixturePolicyDecision(status) {
  return {
    policy_decision_id: "fixture-policy-decision-001",
    decision: status === "held" ? "hold" : "hold",
    reason_code:
      status === "held" ? "M0_FIXTURE_HELD" : "M0_FIXTURE_NO_POLICY_EXECUTION",
    config_hash: ZERO_DIGEST,
    hcs_event_id: null,
    network: "hedera_testnet",
    action_digest: ZERO_DIGEST,
    amount_minor: "0",
    target: "fixture",
    action_selector: "fixture",
    action_type: "fixture",
    asset: "none",
    ceiling_minor: "0",
    nonce: "fixture-nonce",
    expires_at: new Date(0).toISOString(),
  };
}

function fixtureEvidence() {
  return [
    {
      event_id: "fixture-evidence-001",
      event_hash: ZERO_DIGEST,
      topic_id: "fixture-topic",
      event_type: "startup_config",
      state: "pending",
      prev_hash: null,
      payload_digest: ZERO_DIGEST,
      sequence_number: null,
      tx_id: null,
      observed_at: null,
      explorer_url: null,
    },
  ];
}

export function projectRun(row) {
  const labels = jsonObject(row.live_mock_map_json);
  const metadata = jsonObject(row.public_evidence_json);
  const variant = metadata.fixture_state || "pending";
  const status = variant === "held" ? "held" : "pending";
  const liveness = Object.entries(labels).map(([component, state]) => ({
    component,
    state,
    observed_at: null,
  }));
  const unavailableNote =
    variant === "unavailable"
      ? "External dependency is explicitly unavailable in this fixture variant."
      : "Fixture projection. No live chain transaction is represented.";
  return {
    run_id: row.id,
    id: row.id,
    environment: row.environment,
    reset_marker: row.reset_marker,
    status,
    request_id: `fixture-request-${row.id}`,
    fixture: true,
    live: false,
    source_state: {
      state: variant === "unavailable" ? "unavailable" : "fixture",
      live: false,
      label: unavailableNote,
    },
    liveness,
    live_mock_map: labels,
    timeline: TIMELINE.map(([key, state, label]) => ({
      key,
      state:
        variant === "unavailable"
          ? "unavailable"
          : variant === "held" && key === "policy"
            ? "held"
            : state,
      label,
    })),
    quote: { state: "not_started" },
    policy_decisions: [fixturePolicyDecision(status)],
    settlement: { state: "not_started" },
    result: { state: "not_started" },
    defi_action: { state: "not_started" },
    evidence: fixtureEvidence(),
    explorer_links: ["https://hashscan.io/testnet"],
  };
}

export function listRuns(db) {
  return db
    .prepare("SELECT * FROM demo_run ORDER BY rowid DESC")
    .all()
    .map(projectRun);
}

export function getRun(db, id) {
  const row = db.prepare("SELECT * FROM demo_run WHERE id = ?").get(id);
  return row ? projectRun(row) : null;
}
