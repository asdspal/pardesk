import { describe, expect, it } from "vitest";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import {
  createServiceRequestAndQuote,
  acceptQuote,
  lookupQuote,
  rejectQuote,
} from "../src/commerce/commerce.js";
import { commerceFixture, completeCommerceFlow } from "./helpers/commerce.js";

describe("signed deterministic quote lifecycle", () => {
  it("creates one signed quote and makes POST-equivalent lookup idempotent", () => {
    const { db, options, input } = commerceFixture();
    const created = createServiceRequestAndQuote(db, input, options);
    expect(created.terms_digest).toMatch(/^[0-9a-f]{64}$/);
    expect(lookupQuote(db, created.request_id, input.buyer_id).id).toBe(
      created.quote_id,
    );
    expect(
      db
        .prepare("SELECT count(*) count FROM quote WHERE request_id=?")
        .get(created.request_id).count,
    ).toBe(1);
  });

  it("rejects nonce replay", () => {
    const { db, options, input } = commerceFixture();
    createServiceRequestAndQuote(db, input, options);
    expect(() => createServiceRequestAndQuote(db, input, options)).toThrowError(
      /NONCE_REPLAY/,
    );
  });

  it("rejects wrong-signer and tampered signatures", () => {
    const { db, options, input } = commerceFixture();
    const wrong = generateKeyPairSync("ed25519");
    const bad = {
      ...options,
      sign: (hex) =>
        cryptoSign(null, Buffer.from(hex, "hex"), wrong.privateKey).toString(
          "hex",
        ),
    };
    expect(() => createServiceRequestAndQuote(db, input, bad)).toThrowError(
      /invalid ED25519 signature/,
    );
    const malformed = { ...options, sign: () => "00" };
    expect(() =>
      createServiceRequestAndQuote(
        db,
        { ...input, nonce: "nonce-2" },
        malformed,
      ),
    ).toThrowError();
  });

  it("accepts and rejects through terminal quote transitions", () => {
    const { db, options, input } = commerceFixture();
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
    expect(accepted.witness_digest).toMatch(/^[0-9a-f]{64}$/);
    expect(() =>
      acceptQuote(
        db,
        created.quote_id,
        {
          terms_digest: created.terms_digest,
          nonce: input.nonce,
          expires_at: input.expires_at,
        },
        options,
      ),
    ).toThrowError(/terminal quote is immutable|illegal quote transition/);

    const second = createServiceRequestAndQuote(
      db,
      { ...input, nonce: "nonce-2" },
      options,
    );
    const rejected = rejectQuote(
      db,
      second.quote_id,
      { terms_digest: second.terms_digest, reject_reason: "buyer declined" },
      options,
    );
    expect(rejected.status).toBe("rejected");
  });

  it("rejects acceptance bound to the wrong digest", () => {
    const { db, options, input } = commerceFixture();
    const created = createServiceRequestAndQuote(db, input, options);
    expect(() =>
      acceptQuote(
        db,
        created.quote_id,
        {
          terms_digest: "0".repeat(64),
          nonce: input.nonce,
          expires_at: input.expires_at,
        },
        options,
      ),
    ).toThrowError(/QUOTE_TERMS_DIGEST_MISMATCH/);
  });

  it("keeps the complete fixture path verifiable", () => {
    const { db, options, input } = commerceFixture();
    expect(() => completeCommerceFlow(db, options, input)).not.toThrow();
  });
});
