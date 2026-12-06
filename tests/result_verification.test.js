import { describe, expect, it } from "vitest";
import { canonicalJson, digest } from "../src/domain/canonical.js";
import {
  verifyResultCanonical,
  verifySourceObservation,
} from "../src/domain/result-verification.js";
import { expectReason } from "./helpers/domain-fixture.js";

const policy = { freshness_seconds: 30, tolerance_bps: 100 };

function result(observedAt = "1760000000.000000000") {
  const canonical = {
    pool_id: "pool-1",
    quote: { amount_in: "100000000", amount_out: "50924502" },
  };
  return {
    canonical_json: canonicalJson(canonical),
    result_sha256: digest(canonical),
    quote_json: canonicalJson(canonical.quote),
    source_observation_json: JSON.stringify({
      fresh: true,
      requeried: true,
      within_tolerance: true,
      source_block_reference: "block-1",
      observed_at: observedAt,
    }),
  };
}

describe("canonical result and source verification", () => {
  it("accepts a fresh result exactly at the freshness limit", () => {
    const outcome = verifySourceObservation({
      result: result("1760000000.000000000"),
      requery: { amount_out: "50924502", source_block_reference: "block-1" },
      policy,
      now: "1760000030.000000000",
    });
    expect(outcome).toMatchObject({
      fresh: true,
      requeried: true,
      within_tolerance: true,
    });
  });

  it("rejects a result one nanosecond after the freshness limit", () => {
    expectReason(
      () =>
        verifySourceObservation({
          result: result("1760000000.000000000"),
          requery: {
            amount_out: "50924502",
            source_block_reference: "block-1",
          },
          policy,
          now: "1760000030.000000001",
        }),
      "SOURCE_STALE",
    );
  });

  it("rejects a valid-hash tampered report because the stored hash is stale", () => {
    const tampered = result();
    tampered.canonical_json = canonicalJson({
      pool_id: "pool-1",
      quote: { amount_in: "100000000", amount_out: "1" },
    });
    expectReason(
      () => verifyResultCanonical(tampered),
      "RESULT_DIGEST_MISMATCH",
    );
  });

  it("rejects a re-query from a different source reference", () => {
    expectReason(
      () =>
        verifySourceObservation({
          result: result(),
          requery: {
            amount_out: "50924502",
            source_block_reference: "block-2",
          },
          policy,
          now: "1760000001.000000000",
        }),
      "SOURCE_REQUERY_MISMATCH",
    );
  });

  it("rejects a re-query amount outside configured tolerance", () => {
    expectReason(
      () =>
        verifySourceObservation({
          result: result(),
          requery: {
            amount_out: "50000000",
            source_block_reference: "block-1",
          },
          policy,
          now: "1760000001.000000000",
        }),
      "SOURCE_TOLERANCE_EXCEEDED",
    );
  });
});
