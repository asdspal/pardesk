import { describe, expect, it } from "vitest";
import { digest } from "../src/domain/canonical.js";
import { completeCommerceFlow, commerceFixture } from "./helpers/commerce.js";

describe("fixture-backed settlement and delivery", () => {
  it("links request, quote, settlement, result, delivery, and HCS-shaped evidence", () => {
    const { db, options, input } = commerceFixture();
    const flow = completeCommerceFlow(db, options, input);
    expect(flow.delivered.result.delivery_state).toBe("delivered");
    expect(flow.delivered.result.result_sha256).toBe(
      digest(JSON.parse(flow.delivered.result.canonical_json)),
    );
    expect(flow.delivered.hcs_event.event_type).toBe("result_delivered");
    expect(flow.delivered.hcs_event.state).toBe("observed");
    expect(flow.settlement.receipt.tx_id).toBe(
      flow.settlement.settlement.tx_id,
    );
    expect(flow.ledger.event_type).toBe("revenue");
  });

  it("does not treat fixture evidence as a live transaction", () => {
    const { db, options, input } = commerceFixture();
    const flow = completeCommerceFlow(db, options, input);
    expect(flow.ledger.liveness).toBe("mocked");
    expect(flow.delivered.hcs_event.tx_id).toMatch(/^fixture-/);
  });
});
