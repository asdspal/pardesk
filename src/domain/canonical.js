import { createHash } from "node:crypto";

export const HEX64_RE = /^[0-9a-f]{64}$/;
export const HEX128_RE = /^[0-9a-f]{128}$/;
export const CONSENSUS_TS_RE = /^[0-9]+\.[0-9]{9}$/;
export const MINOR_UNIT_RE = /^(0|[1-9][0-9]*)$/;

export class DomainValidationError extends Error {
  constructor(reasonCode, message) {
    super(message);
    this.name = "DomainValidationError";
    this.reasonCode = reasonCode;
    this.statusCode = 409;
  }
}

export function fail(reasonCode, message = reasonCode) {
  throw new DomainValidationError(reasonCode, message);
}

export function assertMinorUnit(value, field = "amount_minor") {
  if (typeof value !== "string" || !MINOR_UNIT_RE.test(value)) {
    fail(
      "INVALID_MINOR_UNIT",
      `${field} must be a canonical non-negative integer minor-unit string`,
    );
  }
  return value;
}

export function assertHex64(value, field = "digest") {
  if (typeof value !== "string" || !HEX64_RE.test(value)) {
    fail(
      "INVALID_HEX_DIGEST",
      `${field} must be a lowercase SHA-256 hex digest`,
    );
  }
  return value;
}

export function assertHex128(value, field = "signature") {
  if (typeof value !== "string" || !HEX128_RE.test(value)) {
    fail(
      "INVALID_ED25519_SIGNATURE_FORMAT",
      `${field} must be lowercase 64-byte hex`,
    );
  }
  return value;
}

export function assertConsensusTimestamp(value, field = "consensus_timestamp") {
  if (typeof value !== "string" || !CONSENSUS_TS_RE.test(value)) {
    fail(
      "INVALID_CONSENSUS_TIMESTAMP",
      `${field} must use seconds.nanoseconds with exactly 9 fractional digits`,
    );
  }
  return value;
}

export function assertNonEmptyString(value, field) {
  if (typeof value !== "string" || value.length === 0) {
    fail("EMPTY_REQUIRED_FIELD", `${field} must be non-empty`);
  }
  return value;
}

function canonicalize(value) {
  if (value === null || typeof value === "boolean")
    return JSON.stringify(value);
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value))
      fail("INVALID_JSON_NUMBER", "JSON numbers must be finite");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  if (typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`)
      .join(",")}}`;
  }
  fail("INVALID_JSON_VALUE", "value is not JSON canonicalizable");
}

export function canonicalJson(value) {
  return canonicalize(value);
}

export function sha256Hex(textOrBytes) {
  return createHash("sha256").update(textOrBytes).digest("hex");
}

export function digest(value) {
  return sha256Hex(canonicalJson(value));
}

export function actionDigest({
  network,
  action_type,
  target,
  selector,
  asset,
  amount_minor,
  nonce,
  expiry,
}) {
  assertMinorUnit(amount_minor);
  return digest({
    network,
    action_type,
    target,
    selector,
    asset,
    amount_minor,
    nonce,
    expiry,
  });
}

export function parseJsonObject(text, reasonCode = "INVALID_JSON_OBJECT") {
  try {
    const value = JSON.parse(text || "{}");
    if (!value || typeof value !== "object" || Array.isArray(value))
      fail(reasonCode, "expected JSON object");
    return value;
  } catch (error) {
    if (error instanceof DomainValidationError) throw error;
    fail(reasonCode, error.message);
  }
}

export function assertClosedSettlementReceipt(receipt) {
  const required = [
    "tx_id",
    "payer",
    "recipient",
    "asset",
    "amount_minor",
    "network",
    "consensus_timestamp",
  ];
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) {
    fail("INVALID_SETTLEMENT_RECEIPT", "settlement receipt must be an object");
  }
  const keys = Object.keys(receipt).sort();
  if (keys.join(",") !== required.slice().sort().join(",")) {
    fail(
      "OPEN_SETTLEMENT_RECEIPT",
      "settlement receipt must have exactly the closed typed key set",
    );
  }
  required.forEach((key) =>
    assertNonEmptyString(receipt[key], `receipt.${key}`),
  );
  assertMinorUnit(receipt.amount_minor, "receipt.amount_minor");
  assertConsensusTimestamp(
    receipt.consensus_timestamp,
    "receipt.consensus_timestamp",
  );
  return receipt;
}
