import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("read-only SaucerSwap venue probe contract", () => {
  it("is explicitly no-signing and cannot submit a transaction", () => {
    const source = readFileSync("scripts/probe-venue.js", "utf8");
    expect(source).toMatch(/process\.argv\.includes\((["'])--read-only\1\)/);
    expect(source).toContain("transaction_submitted: false");
    expect(source).not.toContain("eth_sendTransaction");
    expect(source).not.toContain("eth_sendRawTransaction");
    expect(source).not.toContain("PrivateKey");
    expect(source).toContain("eth_call");
  });
});
