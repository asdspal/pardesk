import { digest, fail, parseJsonObject } from "./canonical.js";

function consensusToNanos(value) {
  const [seconds, nanos] = String(value).split(".");
  return BigInt(seconds) * 1000000000n + BigInt(nanos);
}

function amountWithinTolerance(expected, observed, toleranceBps) {
  const a = BigInt(expected);
  const b = BigInt(observed);
  const difference = a > b ? a - b : b - a;
  return difference * 10000n <= a * BigInt(toleranceBps);
}

export function verifyResultCanonical(result) {
  const canonical =
    typeof result.canonical_json === "string"
      ? parseJsonObject(result.canonical_json)
      : result;
  const computed = digest(canonical);
  if (result.result_sha256 && computed !== result.result_sha256)
    fail("RESULT_DIGEST_MISMATCH");
  return computed;
}

export function verifySourceObservation({ result, requery, policy, now }) {
  verifyResultCanonical(result);
  const observation =
    typeof result.source_observation_json === "string"
      ? parseJsonObject(result.source_observation_json)
      : result.source_observation_json;
  if (!requery) fail("SOURCE_REQUERY_MISSING");
  const ageNanos =
    consensusToNanos(now) - consensusToNanos(observation.observed_at);
  const fresh =
    ageNanos >= 0n &&
    ageNanos <= BigInt(policy.freshness_seconds) * 1000000000n;
  if (!fresh) fail("SOURCE_STALE");
  const originalQuote = parseJsonObject(result.quote_json);
  const expectedOut = originalQuote.amount_out;
  const observedOut = requery.amount_out;
  if (requery.source_block_reference !== observation.source_block_reference)
    fail("SOURCE_REQUERY_MISMATCH");
  const withinTolerance = amountWithinTolerance(
    expectedOut,
    observedOut,
    policy.tolerance_bps,
  );
  if (!withinTolerance) fail("SOURCE_TOLERANCE_EXCEEDED");
  return {
    fresh,
    requeried: true,
    within_tolerance: withinTolerance,
    source_block_reference: observation.source_block_reference,
    observed_at: observation.observed_at,
  };
}
