// Exports the frozen live projection as a static site in dist/.
// The demo data is historical fact (payment settled, evidence published),
// so a read-only static snapshot serves exactly what the server would.
// API responses are captured byte-exact from a running server (SOURCE)
// so the static build can never drift from real projection logic.
import {
  cpSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";

const SOURCE = process.env.SOURCE_URL || "http://127.0.0.1:3000";
const OUT = "dist";

rmSync(OUT, { recursive: true, force: true });
mkdirSync(`${OUT}/v1/runs`, { recursive: true });
cpSync("public", OUT, { recursive: true });

// Route JSON fetches to static .json snapshots.
const appJs = readFileSync(`${OUT}/app.js`, "utf8");
const marker = "const response = await fetch(path, {";
const replacement = "const response = await fetch(path + '.json', {";
if (!appJs.includes(marker)) throw new Error("app.js patch marker not found");
writeFileSync(`${OUT}/app.js`, appJs.replace(marker, replacement));

for (const path of ["/v1/runs/latest", "/v1/agents", "/v1/policy"]) {
  const response = await fetch(`${SOURCE}${path}`);
  if (!response.ok) {
    throw new Error(
      `${SOURCE}${path} returned ${response.status} — is the live server running?`,
    );
  }
  writeFileSync(
    `${OUT}${path}.json`,
    JSON.stringify(await response.json(), null, 2),
  );
}
console.log(`exported static snapshot from ${SOURCE} to ${OUT}/`);
