import Database from "better-sqlite3";
import { readFileSync } from "node:fs";

export const MIGRATION_PATH = "2_system_design/migrations/001_schema.sql";
export const SCHEMA_COPY_PATH = "2_system_design/schema.sql";

export function migrationSql(path = MIGRATION_PATH) {
  return readFileSync(path, "utf8");
}

export function stripGeneratedHeader(sql) {
  return sql.replace(/^-- generated from the single source migration\n/, "");
}

export function migrate(db, path = MIGRATION_PATH) {
  db.pragma("foreign_keys = ON");
  db.exec(migrationSql(path));
  return db;
}

export function createDatabase(filename = ":memory:") {
  const db = new Database(filename);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  const alreadyMigrated = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='demo_run'",
    )
    .get();
  if (!alreadyMigrated) migrate(db);
  return db;
}

export function schemaCopyMatchesMigration() {
  return (
    stripGeneratedHeader(migrationSql()) ===
    readFileSync(SCHEMA_COPY_PATH, "utf8")
  );
}

export function tableNames(db) {
  return db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((row) => row.name);
}

export function narrowTriggerNames(db) {
  return db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name",
    )
    .all()
    .map((row) => row.name);
}
