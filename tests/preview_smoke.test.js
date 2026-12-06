import { chromium } from "@playwright/test";
import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";

const configuredBaseUrl =
  process.env.PREVIEW_BASE_URL || "http://127.0.0.1:3000";

async function externalPreviewAvailable() {
  try {
    const response = await fetch(`${configuredBaseUrl}/health`);
    return response.ok;
  } catch {
    return false;
  }
}

async function previewTarget() {
  if (await externalPreviewAvailable()) {
    return { baseUrl: configuredBaseUrl, app: null, external: true };
  }
  if (process.env.PREVIEW_REQUIRE_EXTERNAL === "1") {
    throw new Error(
      `external Compose preview is unavailable at ${configuredBaseUrl}`,
    );
  }
  const app = buildApp({ logger: false });
  const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
  return { baseUrl, app, external: false };
}

describe("Docker Compose walking-skeleton browser preview", () => {
  it("loads the fixture dashboard and observes honest labels through the browser", async () => {
    const target = await previewTarget();
    const browser = await chromium.launch({
      executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome",
      headless: true,
      args: ["--no-sandbox"],
    });
    try {
      const page = await browser.newPage();
      await page.goto(target.baseUrl, { waitUntil: "domcontentloaded" });
      await page.getByRole("heading", { name: "ParDesk" }).waitFor();
      await page
        .getByText("Fixture projection. No live chain transaction")
        .waitFor();
      await page.getByText("fixture-only preview").waitFor();
      expect(
        await page.getByRole("heading", { name: "ParDesk" }).isVisible(),
      ).toBe(true);
      const apiState = await page.evaluate(async () => {
        const response = await fetch("/v1/runs/latest");
        const body = await response.json();
        return {
          status: response.status,
          live: body.live,
          fixture: body.fixture,
        };
      });
      expect(apiState).toEqual({ status: 200, live: false, fixture: true });
      if (process.env.PREVIEW_REQUIRE_EXTERNAL === "1") {
        expect(target.external).toBe(true);
      }
    } finally {
      await browser.close();
      if (target.app) await target.app.close();
    }
  });
});
