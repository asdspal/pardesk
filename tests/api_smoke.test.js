import { afterAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { FIXTURE_RUN_ID } from "../src/db/fixture.js";

const app = buildApp({ logger: false });
let base;

describe("fixture-backed run API", () => {
  afterAll(async () => app.close());

  it("serves health, latest run, run detail, and policy with honest fixture labels", async () => {
    base = await app.listen({ host: "127.0.0.1", port: 0 });
    const health = await fetch(`${base}/health`).then((r) => r.json());
    expect(health.status).toBe("ok");
    expect(health.live).toBe(false);

    const latestResponse = await fetch(`${base}/v1/runs/latest`, {
      headers: { "x-correlation-id": "api-smoke-correlation" },
    });
    expect(latestResponse.headers.get("x-correlation-id")).toBe(
      "api-smoke-correlation",
    );
    const latest = await latestResponse.json();
    expect(latest.id).toBe(FIXTURE_RUN_ID);
    expect(latest.live).toBe(false);
    expect(latest.source_state.label).toMatch(/Fixture projection/);
    expect(latest.timeline.length).toBeGreaterThanOrEqual(4);
    expect(latest.run_id).toBe(FIXTURE_RUN_ID);
    expect(latest.request_id).toContain("fixture-request");
    expect(Array.isArray(latest.liveness)).toBe(true);
    expect(latest.policy_decisions).toHaveLength(1);
    expect(latest.evidence).toHaveLength(1);

    const detail = await fetch(`${base}/v1/runs/${FIXTURE_RUN_ID}`).then((r) =>
      r.json(),
    );
    expect(detail.live_mock_map.projection).toBe("mocked");

    const policy = await fetch(`${base}/v1/policy`).then((r) => r.json());
    expect(policy.valid).toBe(true);
    expect(policy.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("represents empty, held, and unavailable lifecycle variants explicitly", async () => {
    const emptyApp = buildApp({ logger: false, seedFixture: false });
    const emptyBase = await emptyApp.listen({ host: "127.0.0.1", port: 0 });
    const empty = await fetch(`${emptyBase}/v1/runs/latest`).then((r) =>
      r.json(),
    );
    expect(empty).toEqual({
      state: "empty",
      message: "No run exists in the local projection.",
    });
    await emptyApp.close();

    const held = await fetch(`${base}/v1/runs/fixture-run-held-001`).then((r) =>
      r.json(),
    );
    expect(held.status).toBe("held");
    expect(held.policy_decisions[0].decision).toBe("hold");

    const unavailable = await fetch(
      `${base}/v1/runs/fixture-run-unavailable-001`,
    ).then((r) => r.json());
    expect(unavailable.source_state.state).toBe("unavailable");
    expect(
      unavailable.timeline.every((item) => item.state === "unavailable"),
    ).toBe(true);
  });

  it("rejects unsupported run creation without mutating the fixture projection", async () => {
    const response = await fetch(`${base}/v1/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fixture: true }),
    });
    expect(response.status).toBe(501);
    expect((await response.json()).error.code).toBe(
      "RUN_CREATION_NOT_IMPLEMENTED",
    );
    const list = await fetch(`${base}/v1/runs`).then((r) => r.json());
    expect(list.runs).toHaveLength(3);
    expect(list.next_cursor).toBeNull();
    expect(list.source_state).toBe("unavailable");
  });
});
