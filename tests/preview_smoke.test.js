import { chromium } from "@playwright/test";
import { describe, expect, it } from "vitest";

const baseUrl = process.env.PREVIEW_BASE_URL || "http://127.0.0.1:3000";

describe("Docker Compose walking-skeleton browser preview", () => {
  it("loads the fixture dashboard and observes honest labels through the browser", async () => {
    const browser = await chromium.launch({
      executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome",
      headless: true,
      args: ["--no-sandbox"],
    });
    try {
      const page = await browser.newPage();
      await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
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
    } finally {
      await browser.close();
    }
  });
});
