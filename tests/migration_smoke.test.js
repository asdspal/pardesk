import { describe, expect, it } from "vitest";
import {
  createDatabase,
  narrowTriggerNames,
  schemaCopyMatchesMigration,
  tableNames,
} from "../src/db/migrate.js";
import { seedFixtureRun, FIXTURE_RUN_ID } from "../src/db/fixture.js";
import { getRun } from "../src/db/read-runs.js";

describe("migration-backed SQLite projection", () => {
  it("loads the canonical migration into a clean database", () => {
    const db = createDatabase(":memory:");
    expect(db.pragma("user_version", { simple: true })).toBe(3);
    expect(tableNames(db)).toHaveLength(20);
    expect(narrowTriggerNames(db)).toHaveLength(9);
    db.close();
  });

  it("keeps schema.sql synchronized with the migration source", () => {
    expect(schemaCopyMatchesMigration()).toBe(true);
  });

  it("projects a fixture run without claiming live evidence", () => {
    const db = createDatabase(":memory:");
    seedFixtureRun(db);
    const run = getRun(db, FIXTURE_RUN_ID);
    expect(run.id).toBe(FIXTURE_RUN_ID);
    expect(run.live).toBe(false);
    expect(run.source_state.label).toMatch(/No live chain transaction/);
    db.close();
  });
});
