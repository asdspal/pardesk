import { existsSync, readFileSync } from "node:fs";

const ARTIFACT = "3_implementation/plan/evidence/testnet-defi-swap.json";
if (!existsSync(ARTIFACT)) {
  console.log(
    JSON.stringify(
      {
        status: "NOT RUN",
        reason: "no testnet defi artifact; run npm run defi:execute",
        live: false,
      },
      null,
      2,
    ),
  );
  process.exit(0);
}
const artifact = JSON.parse(readFileSync(ARTIFACT, "utf8"));
console.log(
  JSON.stringify(
    {
      status: artifact.status,
      live: artifact.live,
      consensus_observed: artifact.consensus_observed,
      explorer: artifact.explorer || null,
      generated_at: artifact.generated_at,
    },
    null,
    2,
  ),
);
process.exit(0);
