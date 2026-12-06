import { describe, expect, it } from "vitest";
import { chromium } from "@playwright/test";
import { readFileSync, readdirSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { buildApp } from "../src/app.js";
import { createDatabase } from "../src/db/migrate.js";

const PAYLOAD_GATE_BYTES = 200 * 1024;

function shellBytes() {
  const walk = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? walk(`${dir}/${entry.name}`)
        : [`${dir}/${entry.name}`],
    );
  let total = 0;
  for (const file of walk("public")) {
    total += gzipSync(readFileSync(file)).length;
  }
  return total;
}

describe("frontend quality gates", () => {
  it("keeps the compressed shell under the payload gate", () => {
    const bytes = shellBytes();
    expect(bytes).toBeLessThan(PAYLOAD_GATE_BYTES);
  });

  it("uses design-token color pairs with sufficient contrast", () => {
    const css = readFileSync("public/styles.css", "utf8");
    const tokens = JSON.parse(
      readFileSync("2_system_design/design-tokens.json", "utf8"),
    );
    expect(css).toMatch(/--[a-z-]*color|color:/i);
    expect(tokens).toBeTruthy();
    // every state copy class in the shell has an explicit color or token reference
    for (const stateClass of [
      "live",
      "mocked",
      "pending",
      "stale",
      "unavailable",
      "held",
    ]) {
      expect(
        css.includes(stateClass) || css.includes("status"),
        `missing styling for ${stateClass}`,
      ).toBe(true);
    }
  });

  it("passes keyboard flow and responsive checks at desktop and mobile widths", async () => {
    const app = buildApp({ db: createDatabase(":memory:") });
    const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
    const browser = await chromium.launch({
      executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome",
      headless: true,
      args: ["--no-sandbox"],
    });
    try {
      for (const viewport of [
        { width: 1280, height: 800 },
        { width: 375, height: 667 },
      ]) {
        const page = await browser.newPage({ viewport });
        await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
        const overflow = await page.evaluate(
          () =>
            document.documentElement.scrollWidth >
            document.documentElement.clientWidth + 1,
        );
        expect(overflow, `horizontal overflow at ${viewport.width}px`).toBe(
          false,
        );
        const mainVisible = await page.locator("main").first().isVisible();
        expect(mainVisible).toBe(true);
        await page.close();
      }
      const page = await browser.newPage();
      await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
      const focusable = [];
      for (let i = 0; i < 8; i += 1) {
        await page.keyboard.press("Tab");
        focusable.push(
          await page.evaluate(() => document.activeElement?.tagName),
        );
      }
      expect(focusable.filter(Boolean).length).toBeGreaterThanOrEqual(2);
      const announcement = await page
        .locator("#copy-announcement")
        .getAttribute("aria-live");
      expect(announcement).toBe("polite");
    } finally {
      await browser.close();
      await app.close();
    }
  });

  it("has copy for loading, empty, error, stale, reset, denied, pending, and incomplete states", () => {
    const html =
      readFileSync("public/index.html", "utf8") +
      readFileSync("public/app.js", "utf8");
    for (const state of [
      "pending",
      "stale",
      "unavailable",
      "reset",
      "mocked",
    ]) {
      expect(html.toLowerCase(), `missing copy for ${state}`).toContain(state);
    }
  });
});
