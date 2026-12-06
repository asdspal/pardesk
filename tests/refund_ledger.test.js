import { describe, expect, it } from "vitest";
import {
  acceptQuote,
  confirmFixtureSettlement,
  createServiceRequestAndQuote,
  refundSettlement,
} from "../src/commerce/commerce.js";
import { commerceFixture } from "./helpers/commerce.js";

function settleWithoutDelivery(db, options, input) {
  const created = createServiceRequestAndQuote(db, input, options);
  const accepted = acceptQuote(
    db,
    created.quote_id,
    {
      terms_digest: created.terms_digest,
      nonce: input.nonce,
      expires_at: input.expires_at,
    },
    options,
  );
  confirmFixtureSettlement(db, accepted.settlement_id, options);
  return { created, accepted };
}

describe("refund reconciliation and ledger", () => {
  it("creates one bounded refund and refund ledger event after post-settlement delivery failure", () => {
    const { db, options, input } = commerceFixture();
    const { accepted } = settleWithoutDelivery(db, options, input);
    const refunded = refundSettlement(db, accepted.settlement_id, options);
    expect(refunded.settlement.status).toBe("refunded");
    expect(refunded.settlement.refund_recipient).toBe(input.buyer_id);
    expect(refunded.ledger.event_type).toBe("refund");
    expect(refunded.ledger.amount_minor).toBe(accepted.quote.amount_minor);
  });

  it("rejects refund amounts above the cap", () => {
    const { db, options, input } = commerceFixture();
    const { accepted } = settleWithoutDelivery(db, options, input);
    expect(() =>
      refundSettlement(db, accepted.settlement_id, {
        ...options,
        amountMinor: "101",
      }),
    ).toThrowError(/refund amount exceeds/);
  });

  it("rejects replayed refund transaction ids through the shared registry", () => {
    const { db, options, input } = commerceFixture();
    const first = settleWithoutDelivery(db, options, input);
    refundSettlement(db, first.accepted.settlement_id, {
      ...options,
      refundTxId: "refund-shared",
    });
    const second = settleWithoutDelivery(db, options, {
      ...input,
      nonce: "nonce-2",
    });
    expect(() =>
      refundSettlement(db, second.accepted.settlement_id, {
        ...options,
        refundTxId: "refund-shared",
      }),
    ).toThrowError(/replay|already|duplicate|unique/i);
  });
});
