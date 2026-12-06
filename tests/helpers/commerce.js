import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { createDatabase } from "../../src/db/migrate.js";
import {
  acceptQuote,
  addRevenueLedger,
  buildEvidenceExport,
  confirmFixtureSettlement,
  createServiceRequestAndQuote,
  deliverFixtureResult,
  qualifyCounterparty,
} from "../../src/commerce/commerce.js";

export function commerceFixture() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const buyer = "0.0.9999";
  const options = {
    signerAccount: buyer,
    sellerAccount: "0.0.1000",
    sign: (hex) =>
      cryptoSign(null, Buffer.from(hex, "hex"), privateKey).toString("hex"),
    resolvePublicKey: (account) => (account === buyer ? publicKey : null),
    knownCounterparties: [buyer],
    builderAccounts: ["0.0.1000"],
  };
  const db = createDatabase(":memory:");
  const input = {
    buyer_id: buyer,
    token_in: "0.0.1",
    token_out: "0.0.2",
    trade_size_minor: "100",
    requested_at: "2026-01-01T00:00:00Z",
    nonce: "nonce-1",
    expires_at: "2027-01-01T00:00:00Z",
  };
  return { db, options, input, buyer, privateKey, publicKey };
}

export function completeCommerceFlow(db, options, input) {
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
  const settlement = confirmFixtureSettlement(
    db,
    accepted.settlement_id,
    options,
  );
  const delivered = deliverFixtureResult(
    db,
    accepted.settlement_id,
    {},
    options,
  );
  const ledger = addRevenueLedger(db, accepted.settlement_id, options);
  return { created, accepted, settlement, delivered, ledger };
}

export function qualifiedCommerceFlow(db, options, input) {
  const flow = completeCommerceFlow(db, options, input);
  const qualification = qualifyCounterparty(
    db,
    flow.accepted.settlement_id,
    {
      attestation: {
        name_or_team: "Independent tester",
        contact_handle: "@tester",
        method: "video call",
        date: "2026-12-06",
      },
      sign: options.sign,
    },
    options,
  );
  const exported = buildEvidenceExport(db, flow.created.run_id, options);
  return { ...flow, qualification, exported };
}
