export const FIXTURE_RUN_ID = "fixture-run-001";
export const FIXTURE_HELD_RUN_ID = "fixture-run-held-001";
export const FIXTURE_UNAVAILABLE_RUN_ID = "fixture-run-unavailable-001";

function insertFixtureRun(db, runId, fixtureState) {
  db.prepare(
    `INSERT INTO demo_run (id, environment, reset_marker, live_mock_map_json, public_evidence_json, created_at)
     VALUES (?, ?, ?, json(?), json(?), ?)
     ON CONFLICT(id) DO NOTHING`,
  ).run(
    runId,
    "local",
    "fixture-v1",
    JSON.stringify({
      browser: "mocked",
      api: "mocked",
      projection: "mocked",
      ens: "unavailable",
      settlement: "unavailable",
      hcs: "unavailable",
      saucerswap: "unavailable",
    }),
    JSON.stringify({ fixture_state: fixtureState }),
    new Date(0).toISOString(),
  );
}

export function seedFixtureRun(db, runId = FIXTURE_RUN_ID) {
  insertFixtureRun(db, runId, runId === FIXTURE_RUN_ID ? "pending" : "pending");
  return runId;
}

export function seedFixtureStates(db) {
  const existing = db
    .prepare("SELECT COUNT(*) AS count FROM demo_run")
    .get().count;
  if (existing > 0) return [];
  insertFixtureRun(db, FIXTURE_UNAVAILABLE_RUN_ID, "unavailable");
  insertFixtureRun(db, FIXTURE_HELD_RUN_ID, "held");
  insertFixtureRun(db, FIXTURE_RUN_ID, "pending");
  return [FIXTURE_RUN_ID, FIXTURE_HELD_RUN_ID, FIXTURE_UNAVAILABLE_RUN_ID];
}
