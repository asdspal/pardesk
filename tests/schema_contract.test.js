import { describe, expect, it } from "vitest";
import { createDatabase } from "../src/db/migrate.js";
import {
  assertClosedSettlementReceipt,
  assertConsensusTimestamp,
  assertHex64,
  assertMinorUnit,
  DomainValidationError,
} from "../src/domain/canonical.js";
import { loadOpenApi, parseYamlUnique } from "../src/domain/openapi.js";

function expectDomainReason(fn, reasonCode) {
  expect(fn).toThrowError(DomainValidationError);
  try {
    fn();
  } catch (error) {
    expect(error.reasonCode).toBe(reasonCode);
    return;
  }
  throw new Error("unreachable");
}

describe("schema contract strict formats", () => {
  it("rejects non-canonical or empty minor-unit amounts", () => {
    for (const value of ["", "01", "-1", "1.5", "abc"]) {
      expectDomainReason(() => assertMinorUnit(value), "INVALID_MINOR_UNIT");
    }
    expect(assertMinorUnit("0")).toBe("0");
    expect(assertMinorUnit("1000000")).toBe("1000000");
  });

  it("rejects uppercase, short, and non-hex digests", () => {
    for (const value of ["A".repeat(64), "0".repeat(63), "g".repeat(64), ""]) {
      expectDomainReason(() => assertHex64(value), "INVALID_HEX_DIGEST");
    }
    expect(assertHex64("a".repeat(64))).toBe("a".repeat(64));
  });

  it("rejects invalid consensus timestamp shapes", () => {
    for (const value of [
      "1",
      "1.1",
      "1.1234567890",
      "a.000000000",
      "1.abcdefghi",
      "",
    ]) {
      expectDomainReason(
        () => assertConsensusTimestamp(value),
        "INVALID_CONSENSUS_TIMESTAMP",
      );
    }
    expect(assertConsensusTimestamp("1760000000.000000000")).toBe(
      "1760000000.000000000",
    );
  });

  it("requires the closed settlement receipt key set", () => {
    const receipt = {
      tx_id: "tx",
      payer: "0.0.1",
      recipient: "0.0.2",
      asset: "USDC",
      amount_minor: "1",
      network: "hedera_testnet",
      consensus_timestamp: "1760000000.000000000",
    };
    expect(assertClosedSettlementReceipt(receipt)).toBe(receipt);
    expectDomainReason(
      () => assertClosedSettlementReceipt({ ...receipt, extra: "x" }),
      "OPEN_SETTLEMENT_RECEIPT",
    );
    const missing = { ...receipt };
    delete missing.tx_id;
    expectDomainReason(
      () => assertClosedSettlementReceipt(missing),
      "OPEN_SETTLEMENT_RECEIPT",
    );
    expectDomainReason(
      () =>
        assertClosedSettlementReceipt({
          ...receipt,
          consensus_timestamp: "1760000000.1",
        }),
      "INVALID_CONSENSUS_TIMESTAMP",
    );
  });

  it("migration SQL rejects empty and malformed evidence formats", () => {
    const db = createDatabase(":memory:");
    db.prepare(
      "INSERT INTO demo_run(id,environment,reset_marker,live_mock_map_json,created_at) VALUES ('r','integration','x','{}','t')",
    ).run();
    const insert = db.prepare(
      `INSERT INTO service_request(id,run_id,buyer_id,token_in,token_out,trade_size_minor,requested_at,request_digest,status,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    );
    expect(() =>
      insert.run(
        "q",
        "r",
        "b",
        "a",
        "c",
        "",
        "t",
        "a".repeat(64),
        "created",
        "t",
      ),
    ).toThrow();
    expect(() =>
      insert.run(
        "q",
        "r",
        "b",
        "a",
        "c",
        "1",
        "t",
        "A".repeat(64),
        "created",
        "t",
      ),
    ).toThrow();
    db.close();
  });
});

describe("duplicate-key-safe OpenAPI loading", () => {
  it("rejects duplicate YAML mapping keys before validation", () => {
    expect(() => parseYamlUnique("a: 1\na: 2\n")).toThrow(
      /Map keys must be unique/,
    );
  });

  it("accepts the final OpenAPI document and preserves 17 operations", () => {
    const document = loadOpenApi();
    let count = 0;
    for (const pathItem of Object.values(document.paths)) {
      count += Object.keys(pathItem).filter((method) =>
        ["get", "post", "put", "patch", "delete"].includes(method),
      ).length;
    }
    expect(count).toBe(17);
  });
});
