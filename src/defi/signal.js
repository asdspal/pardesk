import { assertMinorUnit, fail } from "../domain/canonical.js";

export const SIGNAL_STATES = [
  "crossed",
  "below_threshold",
  "stale",
  "unavailable",
  "pair_mismatch",
  "direction_mismatch",
  "source_mismatch",
];

export function priceMovementBps(referencePrice, currentPrice) {
  const reference = Number(referencePrice);
  const current = Number(currentPrice);
  if (
    !Number.isFinite(reference) ||
    !Number.isFinite(current) ||
    reference <= 0
  ) {
    fail(
      "SIGNAL_PRICE_INVALID",
      "signal prices must be positive finite numbers",
    );
  }
  return Math.round(((current - reference) / reference) * 10000);
}

export function isFresh(observedAt, now, freshnessSeconds) {
  const observed = new Date(observedAt).getTime();
  const current = new Date(now).getTime();
  if (!Number.isFinite(observed) || !Number.isFinite(current)) return false;
  return (
    current - observed <= freshnessSeconds * 1000 && current - observed >= -1000
  );
}

export function computeSignal({
  pair,
  direction,
  reference,
  current,
  config,
  now = new Date().toISOString(),
}) {
  for (const key of ["token_in", "token_out"]) {
    if (!pair?.[key]) fail("EMPTY_REQUIRED_FIELD", `pair.${key} is required`);
  }
  const allowedPairs = config.allowed_pairs || [];
  const pairMatch = allowedPairs.some(
    (entry) =>
      (entry.token_in === pair.token_in &&
        entry.token_out === pair.token_out) ||
      (entry.token_in === pair.token_out && entry.token_out === pair.token_in),
  );
  if (!pairMatch) {
    return {
      state: "pair_mismatch",
      reason: "SIGNAL_PAIR_NOT_ALLOWLISTED",
      proposal: null,
    };
  }
  const allowedDirections = config.allowed_directions || ["buy", "sell"];
  if (!allowedDirections.includes(direction)) {
    return {
      state: "direction_mismatch",
      reason: "SIGNAL_DIRECTION_NOT_ALLOWLISTED",
      proposal: null,
    };
  }
  if (!current || !current.price || !current.observed_at) {
    return {
      state: "unavailable",
      reason: "SIGNAL_SOURCE_UNAVAILABLE",
      proposal: null,
    };
  }
  if (
    reference &&
    current.source &&
    reference.source &&
    current.source !== reference.source
  ) {
    return {
      state: "source_mismatch",
      reason: "SIGNAL_SOURCE_MISMATCH",
      proposal: null,
    };
  }
  if (!isFresh(current.observed_at, now, config.source_freshness_seconds)) {
    return {
      state: "stale",
      reason: "SIGNAL_STALE",
      proposal: null,
      terminal: "hold",
    };
  }
  if (!reference || !reference.price) {
    return {
      state: "unavailable",
      reason: "SIGNAL_REFERENCE_UNAVAILABLE",
      proposal: null,
    };
  }
  const movementBps = priceMovementBps(reference.price, current.price);
  const threshold = config.signal_crossing_bps;
  if (Math.abs(movementBps) < threshold) {
    return {
      state: "below_threshold",
      reason: "SIGNAL_BELOW_THRESHOLD",
      movement_bps: movementBps,
      threshold_bps: threshold,
      proposal: null,
      terminal: "hold",
    };
  }
  assertMinorUnit(config.max_amount_minor, "max_amount_minor");
  return {
    state: "crossed",
    movement_bps: movementBps,
    threshold_bps: threshold,
    proposal: {
      action_type: "defi_swap",
      direction,
      token_in: pair.token_in,
      token_out: pair.token_out,
      amount_minor: config.max_amount_minor,
      observed_at: current.observed_at,
      source: current.source || "saucerswap_rest",
    },
  };
}
