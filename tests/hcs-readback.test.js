import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";

describe("HCS evidence read-back projection", () => {
  it("renders pending fixture evidence without consensus or live claims", async () => {
    const app = buildApp();
    const response = await app.inject("/v1/runs/latest");
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.live).toBe(false);
    expect(body.evidence[0]).toMatchObject({
      state: "pending",
      tx_id: null,
      observed_at: null,
    });
    await app.close();
  });
});
