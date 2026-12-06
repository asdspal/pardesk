import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadOpenApi, openApiOperations } from "../src/domain/openapi.js";

const document = loadOpenApi();
const operations = openApiOperations(document);
const schemas = document.components.schemas;

function required(schema) {
  return schema.required || [];
}

describe("OpenAPI error and lifecycle contract", () => {
  it("parses the duplicate-key-safe document with exactly 17 operations", () => {
    expect(operations).toHaveLength(17);
  });

  it("requires 429 on every operation and 404 on every ID-addressed operation", () => {
    for (const { path, method, operation } of operations) {
      expect(operation.responses, `${method} ${path}`).toHaveProperty("429");
      if (path.includes("{"))
        expect(operation.responses, `${method} ${path}`).toHaveProperty("404");
    }
  });

  it("requires 401 and 403 on authenticated mutating operations", () => {
    for (const { path, method, operation } of operations) {
      if (method !== "post") continue;
      expect(operation.responses, `${method} ${path}`).toHaveProperty("401");
      expect(operation.responses, `${method} ${path}`).toHaveProperty("403");
    }
  });

  it("uses a root-level error body with named code and request correlation", () => {
    expect(required(schemas.Error).sort()).toEqual([
      "code",
      "details",
      "message",
      "request_id",
      "retryable",
    ]);
    expect(schemas.Error.properties.code.type).toBe("string");
    expect(schemas.Error.properties.retryable.type).toBe("boolean");
  });

  it("binds delivered run responses to confirmed settlement and delivered result evidence", () => {
    expect(schemas.RunDeliveredResponse.properties.status.enum).toEqual([
      "delivered",
    ]);
    expect(schemas.RunDeliveredResponse.properties.settlement.$ref).toBe(
      "#/components/schemas/SettlementConfirmedProjection",
    );
    expect(schemas.RunDeliveredResponse.properties.result.$ref).toBe(
      "#/components/schemas/ResultDeliveredProjection",
    );
    expect(schemas.RunDeliveredResponse.properties.evidence.minItems).toBe(1);
  });

  it("keeps settlement receipts closed and consensus timestamps exact", () => {
    const receipt = schemas.SettlementReceipt;
    expect(receipt.additionalProperties).toBe(false);
    expect(required(receipt).sort()).toEqual([
      "amount_minor",
      "asset",
      "consensus_timestamp",
      "network",
      "payer",
      "recipient",
      "tx_id",
    ]);
    expect(receipt.properties.consensus_timestamp.pattern).toBe(
      "^[0-9]+\\.[0-9]{9}$",
    );
  });

  it("covers pending, rejected, and qualified counterparty states with proof evidence", () => {
    expect(
      schemas.QualificationResponse.oneOf.map((item) => item.$ref),
    ).toEqual([
      "#/components/schemas/QualificationPending",
      "#/components/schemas/QualificationRejected",
      "#/components/schemas/QualificationQualified",
    ]);
    expect(schemas.QualificationPending.properties.status.enum).toEqual([
      "pending",
    ]);
    expect(schemas.QualificationRejected.properties.status.enum).toEqual([
      "rejected",
    ]);
    expect(schemas.QualificationQualified.properties.status.enum).toEqual([
      "qualified",
    ]);
    for (const field of [
      "settlement_tx_id",
      "proof_digest",
      "attestation_digest",
      "independence_evidence_digest",
    ]) {
      expect(required(schemas.QualificationQualified)).toContain(field);
    }
  });

  it("covers DeFi terminal and non-terminal export evidence variants", () => {
    expect(schemas.DefiEvidence.oneOf.map((item) => item.$ref)).toEqual(
      expect.arrayContaining([
        "#/components/schemas/DefiNotStartedEvidence",
        "#/components/schemas/DefiProposedEvidence",
        "#/components/schemas/DefiAllowedEvidence",
        "#/components/schemas/DefiSubmittedEvidence",
        "#/components/schemas/DefiFailedEvidence",
        "#/components/schemas/DefiDecisionEvidence",
        "#/components/schemas/DefiConfirmedEvidence",
      ]),
    );
    expect(schemas.DefiEvidence.oneOf).toHaveLength(7);
    expect(required(schemas.DefiExecutionReceipt)).toEqual(
      expect.arrayContaining([
        "tx_id",
        "action_digest",
        "amount_in",
        "amount_out",
        "consensus_timestamp",
      ]),
    );
    expect(required(schemas.DefiConfirmedEvidence)).toEqual(
      expect.arrayContaining(["receipt", "observation", "hcs_evidence"]),
    );
  });

  it("distinguishes qualified and non-qualified export manifests", () => {
    expect(schemas.ExportManifest.oneOf.map((item) => item.$ref)).toEqual([
      "#/components/schemas/ExportQualifiedManifest",
      "#/components/schemas/ExportNonQualifiedManifest",
    ]);
    expect(required(schemas.ExportQualifiedManifest)).toContain(
      "qualification_reference",
    );
    expect(required(schemas.ExportNonQualifiedManifest)).toContain(
      "qualification_status",
    );
    expect(
      schemas.ExportNonQualifiedManifest.properties.qualification_status.enum,
    ).toEqual(["not_started", "pending", "rejected", "development_only"]);
  });
});

describe("API error and fixture lifecycle behavior", () => {
  it("returns the contract error shape for a missing run", async () => {
    const app = buildApp();
    const response = await app.inject({
      method: "GET",
      url: "/v1/runs/missing",
    });
    expect(response.statusCode).toBe(404);
    const body = response.json();
    expect(Object.keys(body).sort()).toEqual([
      "code",
      "details",
      "message",
      "request_id",
      "retryable",
    ]);
    expect(body.code).toBe("RUN_NOT_FOUND");
    expect(body.retryable).toBe(false);
    await app.close();
  });

  it("returns pending, held, and unavailable fixture lifecycle variants without live claims", async () => {
    const app = buildApp();
    const response = await app.inject({ method: "GET", url: "/v1/runs" });
    expect(response.statusCode).toBe(200);
    const runs = response.json().runs;
    expect(runs.map((run) => run.status)).toEqual(
      expect.arrayContaining(["pending", "held"]),
    );
    expect(runs.every((run) => run.live === false)).toBe(true);
    const unavailable = runs.find(
      (run) => run.run_id === "fixture-run-unavailable-001",
    );
    expect(unavailable.source_state.state).toBe("unavailable");
    expect(unavailable.evidence[0]).toMatchObject({
      state: "pending",
      prev_hash: null,
      payload_digest: "0".repeat(64),
    });
    await app.close();
  });
});
