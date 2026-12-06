import { chromium } from "@playwright/test";
import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { createDatabase } from "../src/db/migrate.js";
import { encodeIdentityRecord } from "../src/identity/ens.js";
import { buildEnvelope } from "../src/evidence/hcs.js";

function seedIdentity(db, live = 1, status = "resolved") {
  db.prepare(
    "INSERT INTO agent_identity(id,parent_id,identity_type,name,network,node,role,endpoint,record_hash,observed_at,status) VALUES ('root',NULL,'root','pardesk.eth','sepolia','node','root',NULL,?,?,?)",
  ).run("0".repeat(64), "2026-01-01T00:00:00Z", status);
  db.prepare(
    "INSERT INTO agent_identity(id,parent_id,identity_type,name,network,node,role,endpoint,record_hash,observed_at,status) VALUES ('agent','root','agent','research.pardesk.eth','sepolia','node2','agent','https://agent.example',?,?,?)",
  ).run("1".repeat(64), "2026-01-01T00:00:00Z", status);
  const record = encodeIdentityRecord({
    identity_id: "agent",
    record_key: "agent-endpoint[a2a]",
    record_value: "https://agent.example",
    network: "sepolia",
    tx_ref: live ? "0xtx" : null,
    block_hash: live ? "0xblock" : null,
    observed_at: "2026-01-01T00:00:00Z",
    live,
  });
  db.prepare(
    "INSERT INTO identity_record(id,identity_id,record_key,record_value,value_digest,network,tx_ref,block_hash,observed_at,readback_status,live) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
  ).run(
    record.id,
    record.identity_id,
    record.record_key,
    record.record_value,
    record.value_digest,
    record.network,
    record.tx_ref,
    record.block_hash,
    record.observed_at,
    record.readback_status,
    record.live,
  );
}

function seedPendingEvidence(db) {
  for (const id of [
    "fixture-run-unavailable-001",
    "fixture-run-held-001",
    "fixture-run-001",
  ]) {
    db.prepare(
      "INSERT OR IGNORE INTO demo_run(id,environment,reset_marker,live_mock_map_json,created_at) VALUES (?,'local','fixture-v1','{}','2026-01-01T00:00:00Z')",
    ).run(id);
  }
  const envelope = buildEnvelope({
    run_id: "fixture-run-001",
    sequence: 0,
    event_type: "startup_config",
    payload: { config_digest: "fixture" },
    topic_id: "0.0.1",
    tx_id: "0.0.1@1710000000.000000000",
  });
  db.prepare(
    `INSERT INTO audit_event(id,run_id,envelope_version,event_type,event_hash,topic_id,sequence_number,prev_hash,tx_id,payload_json,payload_digest,subject_digest,observed_at,state)
     VALUES ('evidence','fixture-run-001',?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    envelope.envelope_version,
    envelope.event_type,
    envelope.event_hash,
    envelope.topic_id,
    envelope.sequence_number,
    envelope.prev_hash,
    envelope.tx_id,
    envelope.payload_json,
    envelope.payload_digest,
    null,
    null,
    "pending",
  );
}

async function browserPage(db) {
  const app = buildApp({ db });
  const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome",
    headless: true,
    args: ["--no-sandbox"],
  });
  const context = await browser.newContext({
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await context.newPage();
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  return { app, browser, page };
}

describe("identity and evidence dashboard", () => {
  it("renders resolved identity, endpoint, evidence reference, and security limits without secrets", async () => {
    const db = createDatabase(":memory:");
    seedIdentity(db);
    const { app, browser, page } = await browserPage(db);
    try {
      await page.getByRole("heading", { name: "ENS read-back" }).waitFor();
      await page
        .getByText("research.pardesk.eth agent-endpoint[a2a]")
        .waitFor();
      await page.getByText("No custody and no browser keys").waitFor();
      await page.getByText("not claimed as on-chain enforcement").waitFor();
      expect(await page.locator("#agents-state").textContent()).toBe("live");
      expect(await page.content()).not.toMatch(/PRIVATE_KEY|0x[0-9a-f]{64}/i);
      await page.keyboard.press("Tab");
      expect(
        await page.evaluate(() => document.activeElement?.textContent),
      ).toBe("Skip to main content");
    } finally {
      await browser.close();
      await app.close();
    }
  });

  it("renders unavailable identity state explicitly when no read-back exists", async () => {
    const db = createDatabase(":memory:");
    const { app, browser, page } = await browserPage(db);
    try {
      await page
        .getByText("Identity records unavailable — no live ENS claim.")
        .waitFor();
      expect(await page.locator("#agents-state").textContent()).toBe(
        "unavailable",
      );
    } finally {
      await browser.close();
      await app.close();
    }
  });

  it("renders pending evidence, reset copy, explorer links, and copy announcements", async () => {
    const db = createDatabase(":memory:");
    seedPendingEvidence(db);
    const { app, browser, page } = await browserPage(db);
    try {
      await page.getByText("Pending evidence is not consensus.").waitFor();
      await page.getByText("Reset evidence starts a new run chain").waitFor();
      await page.getByText("mocked").first().waitFor();
      await page.getByText("unavailable").first().waitFor();
      expect(await page.locator("#evidence-state").textContent()).toBe(
        "pending",
      );
      const link = page.getByRole("link", { name: "Transaction" });
      expect(await link.getAttribute("href")).toMatch(
        /hashscan\.io\/testnet\/transaction\//,
      );
      await page
        .getByRole("button", { name: "Copy first evidence hash" })
        .click();
      await page.waitForFunction(
        () =>
          document.querySelector("#copy-announcement")?.textContent ===
          "Evidence hash copied",
      );
    } finally {
      await browser.close();
      await app.close();
    }
  });

  it("renders stale identity separately from live and unavailable states", async () => {
    const db = createDatabase(":memory:");
    seedIdentity(db, 0, "stale");
    db.prepare(
      "UPDATE identity_record SET readback_status='stale' WHERE identity_id='agent'",
    ).run();
    const { app, browser, page } = await browserPage(db);
    try {
      await page
        .getByText("research.pardesk.eth agent-endpoint[a2a]")
        .waitFor();
      expect(await page.locator("#agents-state").textContent()).toBe("stale");
      await page
        .getByText("Previously observed data is stale")
        .first()
        .waitFor();
      expect(await page.locator("#agents-state").textContent()).not.toBe(
        "live",
      );
    } finally {
      await browser.close();
      await app.close();
    }
  });
});
