import { describe, expect, it } from "vitest";
import { qualifyCounterparty } from "../src/commerce/commerce.js";
import { completeCommerceFlow, commerceFixture } from "./helpers/commerce.js";

const attestation = {
  name_or_team: "Independent tester",
  contact_handle: "@tester",
  method: "video call",
  date: "2026-12-06",
};

describe("independent counterparty qualification", () => {
  it("qualifies a known non-builder counterparty with valid proof", () => {
    const { db, options, input } = commerceFixture();
    const flow = completeCommerceFlow(db, options, input);
    const q = qualifyCounterparty(
      db,
      flow.accepted.settlement_id,
      { attestation, sign: options.sign },
      options,
    );
    expect(q.status).toBe("qualified");
  });

  it("rejects unknown counterparties", () => {
    const { db, options, input } = commerceFixture();
    const flow = completeCommerceFlow(db, options, input);
    expect(() =>
      qualifyCounterparty(
        db,
        flow.accepted.settlement_id,
        { attestation, sign: options.sign },
        { ...options, knownCounterparties: [] },
      ),
    ).toThrowError(/not in the operator known-counterparty list/);
  });

  it("rejects builder-controlled counterparties", () => {
    const { db, options, input } = commerceFixture();
    const flow = completeCommerceFlow(db, options, input);
    expect(() =>
      qualifyCounterparty(
        db,
        flow.accepted.settlement_id,
        { attestation, sign: options.sign },
        { ...options, builderAccounts: [input.buyer_id] },
      ),
    ).toThrowError(/not in the operator known-counterparty list/);
  });

  it("rejects an invalid qualification signature", () => {
    const { db, options, input } = commerceFixture();
    const flow = completeCommerceFlow(db, options, input);
    expect(() =>
      qualifyCounterparty(
        db,
        flow.accepted.settlement_id,
        { attestation, sign: () => "0".repeat(128) },
        options,
      ),
    ).toThrowError(/invalid ED25519 signature/);
  });
});
