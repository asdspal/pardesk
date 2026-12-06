export const DB_REASON_CODES = Object.freeze({
  INVALID_STATE_TRANSITION: "INVALID_STATE_TRANSITION",
  MIGRATION_SCHEMA_MISMATCH: "MIGRATION_SCHEMA_MISMATCH",
  PROJECTION_ROW_PROTECTED: "PROJECTION_ROW_PROTECTED",
});

export class DatabaseInvariantError extends Error {
  constructor(reasonCode, message) {
    super(message);
    this.name = "DatabaseInvariantError";
    this.reasonCode = reasonCode;
  }
}

export function invalidStateTransition(from, to) {
  return new DatabaseInvariantError(
    DB_REASON_CODES.INVALID_STATE_TRANSITION,
    `invalid state transition from ${from} to ${to}`,
  );
}
