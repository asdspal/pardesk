import { describe, expect, it } from "vitest";
import { independentBuyerGate } from "../src/commerce/live-settlement.js";

describe("live independent-buyer settlement gate", () => {
  it("remains NOT RUN without independently controlled buyer credentials", () => {
    const gate = independentBuyerGate({});
    expect(gate.status).toBe("NOT RUN");
    expect(gate.reason).toMatch(/independent buyer/i);
    expect(gate.live).toBe(false);
  });
});
