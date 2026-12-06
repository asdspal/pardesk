import { describe, expect, it } from "vitest";
import { chromium } from "@playwright/test";
import { buildApp } from "../src/app.js";
import { createDatabase } from "../src/db/migrate.js";
import { FIXTURE_HELD_RUN_ID, FIXTURE_RUN_ID } from "../src/db/fixture.js";
import { commerceFixture, qualifiedCommerceFlow } from "./helpers/commerce.js";

describe("composite demo path", () => {
  it("produces a delivered commercial path plus terminal held DeFi evidence in one run", () => {
    const { db, options, input } = commerceFixture();
    const flow = qualifiedCommerceFlow(db, options, input);
    expect(flow.delivered.result.delivery_state).toBe("delivered");
    expect(flow.qualification.status).toBe("qualified");
    expect(flow.exported.manifest.defi_evidence.state).toBe("held");
    expect(flow.exported.manifest.defi_evidence.terminal).toBe(true);
    expect(flow.ledger.liveness).toBe("mocked");
  });

  it("serves allowed and held run projections with policy, HCS, and evidence labels", async () => {
    const app = buildApp({ logger: false });
    const base = await app.listen({ host: "127.0.0.1", port: 0 });
    try {
      const delivered = await fetch(`${base}/v1/runs/${FIXTURE_RUN_ID}`).then(
        (r) => r.json(),
      );
      expect(delivered.live).toBe(false);
      expect(delivered.live_mock_map.projection).toBe("mocked");
      const held = await fetch(`${base}/v1/runs/${FIXTURE_HELD_RUN_ID}`).then(
        (r) => r.json(),
      );
      expect(held.status).toBe("held");
      expect(held.policy_decisions[0].decision).toBe("hold");
      expect(JSON.stringify(held)).not.toMatch(/approve.and.release/i);
    } finally {
      await app.close();
    }
  });

  it("shows both paths in the browser with live/mocked labels and terminal hold copy", async () => {
    const app = buildApp({ db: createDatabase(":memory:") });
    const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
    const browser = await chromium.launch({
      executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome",
      headless: true,
      args: ["--no-sandbox"],
    });
    try {
      const page = await browser.newPage();
      await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
      const body = await page.locator("body").textContent();
      expect(body).toMatch(/mocked|fixture/i);
      expect(body).toMatch(/held|pending|unavailable/i);
      expect(body).not.toMatch(/approve and release/i);
      const keys = await page.locator("input[type='password']").count();
      expect(keys).toBe(0);
    } finally {
      await browser.close();
      await app.close();
    }
  });
});
