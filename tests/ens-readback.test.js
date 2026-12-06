import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";

describe("ENS read-back API projection", () => {
  it("returns unavailable rather than a hard-coded live identity", async () => {
    const app = buildApp();
    const response = await app.inject("/v1/agents");
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      source_state: "unavailable",
      agents: [],
    });
    await app.close();
  });
});
