# ParDesk demo run guide

This is the judge-facing script for the composite demo. Every claim below is backed by committed evidence under `3_implementation/plan/evidence/`.

## 1. Start the preview

```sh
npm ci
docker compose up --build -d
npm run test:preview
```

Open `http://127.0.0.1:3000`. The dashboard shows the run lifecycle, ENS read-back state, and HCS evidence state with explicit **live / mocked / pending / stale / unavailable** labels. Nothing in the browser can sign anything.

## 2. The two-path composite demo

- **Allowed path**: a fixture commerce run — signed quote, fixture settlement, verified result delivery, ledger events, counterparty qualification, and a digest-complete redacted export. Fixture paths are always labeled `mocked`.
- **Terminal path**: a policy `hold` on the DeFi action (`defi_not_in_commerce_scope` for the commerce run) and rejected over-ceiling proposals. Holds are terminal; there is deliberately no approve-and-release button.

Run the composite proof:

```sh
npm run test:e2e        # browser + projection flow for both paths
npm run test:export     # redacted export integrity, tamper detection
npm run test:restore    # encrypted snapshot restore with evidence links intact
```

## 3. Live testnet evidence (real, operator-supplied)

These are real testnet transactions, verifiable on public explorers:

| Claim                                                          | Evidence                                               | Reference                                                                                                                                                       |
| -------------------------------------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ENS identity written and read back at 12 Sepolia confirmations | `evidence/M2.2.txt`                                    | root tx `0xfc89f92e…`, agent tx `0xb28bdd4e…` on sepolia                                                                                                        |
| HCS envelope mirror-observed on testnet                        | `evidence/M2.3.txt`                                    | topic `0.0.11762322`                                                                                                                                            |
| **Real bounded SaucerSwap V2 swap**                            | `evidence/testnet-defi-swap.json`, `evidence/M4.4.txt` | [tx 0.0.4623512@1796563705.913083196](https://hashscan.io/testnet/transaction/0.0.4623512@1796563705.913083196)                                                 |
| **Real paid commerce loop end-to-end**                         | `evidence/live-commerce.json`                          | payment [tx 0.0.11764675@1796572630.769999271](https://hashscan.io/testnet/transaction/0.0.11764675@1796572630.769999271); HCS delivery on topic `0.0.11762322` |
| **Fleet of three ENS-registered agents**                       | `evidence/fleet-ens.json`                              | `research/treasury/risk.pardesk-test-123.eth` subnames on Sepolia, records verified                                                                             |

The swap swapped 1,000,000 tinybar (exactly the policy ceiling) for SAUCE with a memo exactly equal to the action digest, reconciled against mirror-node records, with HCS decision evidence observed at consensus `1796563841.722360874`.

### The live commerce loop (`scripts/live-commerce.js`)

One command executes the entire commercial product end-to-end on testnet: buyer account -> service request -> ED25519-signed quote -> **real Hedera payment** (memo = quote terms digest, mirror-verified) -> **real SaucerSwap pool report** (QuoterV2 quote + reserves, independently re-queried within tolerance) -> delivery -> HCS evidence publication with mirror observation. The buyer is a builder-controlled secondary account, so the run is labeled `builder_controlled` — development-only revenue evidence, never independent. The dashboard hero, run timeline, settlement explorer link, and source labels all project this run as `live` when the live database is served.

### Honest limitation: the price signal

Testnet has no guaranteed organic trading flow. The threshold-crossed signal was produced by the operator's own real swaps on the shared testnet pool (the documented OD-13 self-induced spike fallback). It is labeled `self-induced` in the artifact. Detection, freshness, policy binding, execution, and reconciliation are real; the _cause_ of the price movement was the operator, not organic flow.

## 4. What is NOT claimed

- No independent-buyer live settlement: the live commerce loop uses a **builder-controlled** buyer and is labeled as such. An independent counterparty can upgrade this to fully independent evidence at demo time.
- No mainnet anything. Ever.
- No live AI model: the evaluation harness runs a deterministic fixture corpus (32 cases); `MODEL_NAME` empty means the fallback path.
- No SaucerSwap V3 order book (excluded per OD-6), no Bloxchain, no Uniswap, no Tachi (excluded per OD-2 through OD-5).

## 5. Reset procedure

```sh
docker compose down
rm -f pardesk.db   # local projection only; HCS and chain state are immutable testnet history
npm run start      # migrations rebuild a clean projection
```

## 6. Verification matrix

| Command                                      | Proves                                                         |
| -------------------------------------------- | -------------------------------------------------------------- |
| `npm run lint` / `npm run format:check`      | toolchain hygiene                                              |
| `npm test`                                   | unit/domain suite (133 tests)                                  |
| `npm run test:integration -- --maxWorkers=4` | integration suite incl. browser                                |
| `npm run probe:testnets`                     | role/account readiness (redacted)                              |
| `npm run probe:ens` / `npm run probe:hcs`    | live identity/evidence adapters                                |
| `npm run probe:saucerswap`                   | read-only venue quote (no tx)                                  |
| `npm run test:testnet`                       | live DeFi gate artifact + honest NOT RUN for independent buyer |
| `npm run test:secrets`                       | repository secret scan                                         |
