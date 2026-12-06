import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";

const ARTIFACT = "3_implementation/plan/evidence/testnet-defi-swap.json";

function loadArtifact() {
  if (!existsSync(ARTIFACT)) return null;
  return JSON.parse(readFileSync(ARTIFACT, "utf8"));
}

describe("live testnet DeFi gate", () => {
  it("produces an artifact with an explicit honest status", () => {
    const artifact = loadArtifact();
    expect(
      artifact,
      "artifact missing — run npm run defi:execute",
    ).toBeTruthy();
    expect([
      "SUCCESS",
      "HELD",
      "UNAVAILABLE",
      "FAILED",
      "NOT RUN",
      "ERROR",
    ]).toContain(artifact.status);
    expect(artifact.secret_values_logged).toBe(false);
    expect(JSON.stringify(artifact)).not.toMatch(
      /302e020100300506032b6570| PRIVATE KEY|privateKey/,
    );
  });

  it("never claims live without mirror-observed receipt and explorer evidence", () => {
    const artifact = loadArtifact();
    if (artifact.status !== "SUCCESS") {
      expect(artifact.live).toBe(false);
      return;
    }
    expect(artifact.live).toBe(true);
    expect(artifact.consensus_observed).toBe(true);
    expect(artifact.stages.mirror.memo_matches_action_digest).toBe(true);
    expect(artifact.stages.mirror.amount_out).toMatch(/^[0-9]+$/);
    expect(BigInt(artifact.stages.mirror.amount_out)).toBeGreaterThanOrEqual(
      BigInt(artifact.stages.bounded_swap.min_out),
    );
    expect(artifact.receipt.tx_id).toBe(artifact.stages.bounded_swap.tx_id);
    expect(artifact.receipt.action_digest).toMatch(/^[0-9a-f]{64}$/);
    expect(artifact.receipt.consensus_timestamp).toMatch(/^[0-9]+\.[0-9]{9}$/);
    expect(artifact.explorer.bounded_swap).toContain(
      "hashscan.io/testnet/transaction/",
    );
    expect(artifact.stages.hcs.mirror_observed).toBe(true);
  });

  it("labels self-induced signal movement honestly", () => {
    const artifact = loadArtifact();
    if (artifact.status === "SUCCESS" || artifact.stages.spike) {
      expect(artifact.stages.spike.label).toMatch(/self-induced/);
    }
  });

  it("keeps the bounded action within the policy ceiling", () => {
    const artifact = loadArtifact();
    if (artifact.stages.bounded_swap) {
      expect(
        BigInt(artifact.stages.bounded_swap.amount_in),
      ).toBeLessThanOrEqual(1000000n);
    }
  });
});
