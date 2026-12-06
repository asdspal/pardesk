import { chromium } from "@playwright/test";
import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { createDatabase } from "../src/db/migrate.js";

describe("identity dashboard accessibility", () => {
  it("exposes skip navigation, labels, focus order, and copy announcements", async () => {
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
      expect(
        await page.getByRole("link", { name: "Skip to main content" }).count(),
      ).toBe(1);
      expect(
        await page.getByRole("navigation", { name: "Primary" }).count(),
      ).toBe(1);
      expect(
        await page
          .getByRole("button", { name: "Copy first evidence hash" })
          .count(),
      ).toBe(1);
      expect(
        await page.locator("#copy-announcement").getAttribute("aria-live"),
      ).toBe("polite");
      await page.keyboard.press("Tab");
      expect(
        await page.evaluate(() => document.activeElement?.textContent),
      ).toBe("Skip to main content");
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => document.activeElement?.tagName)).toBe(
        "A",
      );
      const headings = await page
        .getByRole("heading", { level: 2 })
        .allTextContents();
      expect(headings).toEqual(
        expect.arrayContaining([
          "Run lifecycle",
          "ENS read-back",
          "Evidence state",
          "No custody and no browser keys",
        ]),
      );
    } finally {
      await browser.close();
      await app.close();
    }
  });
});
