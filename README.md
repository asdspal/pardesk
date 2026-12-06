# ParDesk

ParDesk is a testnet-only autonomous commerce and treasury desk walking skeleton. Milestone zero proves a browser-to-API-to-SQLite fixture path with explicit live/mock/unavailable labels. It does not prove live chain execution.

## Runtime

Use Node `24.x` (`.nvmrc` contains `24`). This workspace currently provisions Node `v24.23.0` through the ignored `.toolchain/node24/bin/node` symlink for local verification.

```sh
npm ci
npm run lint
npm test -- --run
npm run test:integration
```

npm `allowScripts` approvals are committed in `package.json` for `better-sqlite3@13.2.0` and `protobufjs` because those pinned dependencies use install scripts.

## Local preview

```sh
npm run start
curl -fsS http://127.0.0.1:3000/v1/runs/latest
```

## Docker Compose preview

```sh
docker compose up --build -d
npm run test:preview
docker compose down
```

The Compose service publishes only `127.0.0.1:3000`. The database path is container-local temporary storage. The browser bundle contains no keys or secrets.

## Read-only venue probe

```sh
npm run probe:venue -- --read-only
```

The probe uses no private key, submits no transaction, and records explicit unavailable states rather than treating failed external reads as success.

## Milestone-two identity and evidence gates

```sh
npm run probe:testnets
npm run probe:ens
npm run probe:hcs
npm run test:chain
npm run test:e2e
npm run test:a11y
npm run test:secrets
```

These commands enforce the testnet-only role map and canonical evidence adapters, but they do not invent operator credentials. A clean checkout without a local `.env` must report explicit `NOT RUN` states. When role-separated throwaway credentials, a Sepolia RPC endpoint, an ENS root name, and an HCS topic ID are supplied locally, the probes must still be rerun before any live claim is made.

The current milestone evidence includes a successful operator-supplied testnet run: redacted role/account probes were ready, ENS root and agent records were written and read back with 12 Sepolia confirmations, and an HCS envelope was observed through the testnet mirror node. Those results validate the adapter path only for the disclosed testnet transactions; they do not make ordinary fixture dashboard runs live.

To execute the live gates, create a local untracked `.env` with role-separated throwaway testnet credentials and the settings shown in `.env.example`, then rerun the probes. Never commit `.env` or private keys.

## Source of truth

The copied contest artifacts under `1_blueprint/`, `2_system_design/`, and `3_implementation/` are the working implementation references for this repository. `.kiro/contest/pardesk-design` outside this repository is a review copy and is not used for implementation.

## Architecture

Browser (read-only static shell) → Fastify API (fixture/live projections, correlation IDs, rate/body caps) → SQLite projection (migration-built, 20 tables, 9 triggers) ← transactional `transition()` boundary with `verify_run()` invariants. Evidence anchors to Hedera HCS as hash-chained envelopes containing digests only; identity anchors to ENS on Sepolia; DeFi execution is policy-bounded SaucerSwap V2 on Hedera testnet. AI output is untrusted input to the deterministic policy engine — it never signs or submits.

## Economic model

The committed policy (`2_system_design/config/policy.example.json`) pins per-rule ceilings keyed by network/action/target/selector/asset, a daily budget (`110000` minor USD) derived from `models/capacity.py` output, alert/stop fractions (0.8/1.0), queue bound (64), and per-job retry/backoff. Refunds are bounded by `refund_cap_minor` and reconcile through the shared transaction registry. Faucet/operator transfers are `capital_movement`, never profit.

## Live versus mocked matrix

| Component                                | State                                          | Evidence                                                |
| ---------------------------------------- | ---------------------------------------------- | ------------------------------------------------------- |
| ENS identity write/read-back (Sepolia)   | LIVE (operator testnet run)                    | `3_implementation/plan/evidence/M2.2.txt`               |
| HCS evidence envelope mirror observation | LIVE (operator testnet run)                    | `3_implementation/plan/evidence/M2.3.txt`               |
| SaucerSwap V2 bounded swap               | LIVE — one real reconciled testnet swap        | `3_implementation/plan/evidence/testnet-defi-swap.json` |
| Price-spike signal cause                 | self-induced (labeled), detection real         | same artifact                                           |
| Commerce settlement/delivery fixtures    | MOCKED                                         | `3_implementation/plan/evidence/M3.*.txt`               |
| Independent-buyer live settlement        | NOT RUN (explicit)                             | `3_implementation/plan/evidence/M3.5.txt`               |
| AI model evaluation                      | MOCKED deterministic corpus, 32 cases          | `3_implementation/plan/evidence/M4.2.txt`               |
| Public hosting                           | UNRESOLVED — reproducible Compose preview only | `docs/demo-run.md`                                      |

## Partner scope and exclusions

In scope: Hedera (testnet), ENS on Sepolia, SaucerSwap V2. Explicitly out of scope per OD-2 through OD-5: Bloxchain, Uniswap, and Tachi. The SaucerSwap V3 order book is excluded per OD-6.

## Known limitations

- System design proceeded with open findings (OD-21); remaining implementation debt is tracked in `3_implementation/plan/evidence/design-debt-report.json` — D10 composite demo debt is closed by M5.1, D11 export fixtures are closed by M5.4.
- The self-induced signal means the demo proves the detection-and-execution pipeline, not organic alpha.
- M3.5 independent-buyer settlement is an honest `NOT RUN`.
- `npm audit` reports dependency vulnerabilities through the pinned SDK chain; see milestone-zero notes before any production-ish reuse.

See `SECURITY.md` for key handling and `docs/demo-run.md` for the judge-facing script.
