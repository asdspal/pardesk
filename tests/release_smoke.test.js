import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const PREVIEW = process.env.PREVIEW_BASE_URL || "http://127.0.0.1:3000";

async function getJson(path) {
  const response = await fetch(`${PREVIEW}${path}`);
  return { status: response.status, body: await response.json() };
}

describe("release smoke", () => {
  it("serves health and the demo route with honest labels", async () => {
    const health = await getJson("/health");
    expect(health.status).toBe(200);
    expect(health.body.status).toBe("ok");

    const latest = await getJson("/v1/runs/latest");
    expect(latest.status).toBe(200);
    const serialized = JSON.stringify(latest.body);
    expect(serialized).toMatch(/mocked|fixture/i);
    expect(serialized).not.toMatch(/302e020100/);
    expect(serialized).not.toMatch(/BEGIN [A-Z ]*PRIVATE KEY/);
  });

  it("exposes live/mock/unavailable state copy on the shell", async () => {
    const response = await fetch(PREVIEW);
    const html = await response.text();
    const appJs = readFileSync("public/app.js", "utf8");
    expect(html.length).toBeGreaterThan(100);
    expect(appJs.toLowerCase()).toMatch(/mocked/);
    expect(appJs.toLowerCase()).toMatch(/unavailable|pending/);
  });

  it("serves the policy projection with validation state", async () => {
    const policy = await getJson("/v1/policy");
    expect(policy.status).toBe(200);
    expect(policy.body.valid).toBe(true);
    expect(policy.body.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("does not leak secret-shaped values through any public endpoint", async () => {
    for (const path of [
      "/health",
      "/v1/runs/latest",
      "/v1/policy",
      "/v1/agents",
    ]) {
      const response = await fetch(`${PREVIEW}${path}`);
      const text = await response.text();
      expect(text).not.toMatch(/302e020100300506032b6570/);
      expect(text).not.toMatch(/0x[0-9a-fA-F]{64}/);
    }
  });
});
