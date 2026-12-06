import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";

const readme = readFileSync("README.md", "utf8");
const security = readFileSync("SECURITY.md", "utf8");
const demoRun = readFileSync("docs/demo-run.md", "utf8");

describe("release documentation", () => {
  it("documents setup, architecture, economic model, and run commands", () => {
    expect(readme).toMatch(/## Architecture/);
    expect(readme).toMatch(/## Economic model/);
    expect(readme).toMatch(/npm ci/);
    expect(readme).toMatch(/docker compose up --build -d/);
  });

  it("publishes a live-versus-mocked matrix with evidence paths", () => {
    expect(readme).toMatch(/Live versus mocked matrix/);
    expect(readme).toMatch(/NOT RUN/);
    expect(readme).toMatch(/testnet-defi-swap\.json/);
    for (const row of ["LIVE", "MOCKED", "NOT RUN", "UNRESOLVED"]) {
      expect(readme).toContain(row);
    }
  });

  it("names only supported partners and excludes the rest", () => {
    expect(readme).toMatch(/Bloxchain, Uniswap, and Tachi/);
    expect(readme).toMatch(/out of scope/i);
    expect(demoRun).toMatch(/no Bloxchain, no Uniswap, no Tachi/i);
  });

  it("documents security limits and testnet-only scope", () => {
    expect(security).toMatch(/testnet-only/i);
    expect(security).toMatch(/never committed/);
    expect(security).toMatch(/Role separation/);
    expect(security).toMatch(/terminal `held` decision is final/);
    expect(readme).toMatch(/testnet-only/i);
  });

  it("records known limitations and narrowed claims", () => {
    expect(readme).toMatch(/Known limitations/);
    expect(readme).toMatch(/self-induced/);
    expect(demoRun).toMatch(/NOT claimed/);
    expect(demoRun).toMatch(/not organic flow/);
  });

  it("links every live claim to its evidence", () => {
    expect(demoRun).toContain("evidence/M2.2.txt");
    expect(demoRun).toContain("evidence/M2.3.txt");
    expect(demoRun).toContain("evidence/M4.4.txt");
    expect(demoRun).toContain(
      "hashscan.io/testnet/transaction/0.0.4623512@1796563705.913083196",
    );
    expect(
      existsSync("3_implementation/plan/evidence/testnet-defi-swap.json"),
    ).toBe(true);
  });

  it("never presents design as fully locked or fixture as live", () => {
    expect(readme).not.toMatch(/design (was |is )?(fully )?(passed|locked)/i);
    expect(readme).toMatch(/open findings/);
  });

  it("documents the reset procedure", () => {
    expect(demoRun).toMatch(/Reset procedure/);
    expect(demoRun).toMatch(/docker compose down/);
  });
});
