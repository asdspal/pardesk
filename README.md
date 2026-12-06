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

These commands enforce the testnet-only role map and canonical evidence adapters, but they do not invent operator credentials. In the current checkout the live ENS and HCS probes report explicit `NOT RUN` states because throwaway Hedera/Sepolia role credentials, a Sepolia RPC endpoint, an ENS root name, and an HCS topic ID have not been supplied. Consequently:

- no ENS write or live read-back is claimed;
- no HCS submission or mirror consensus observation is claimed;
- the dashboard still renders fixture/pending/stale/unavailable states without converting them into live success.

To execute the live gates, create a local untracked `.env` with role-separated throwaway testnet credentials and the settings shown in `.env.example`, then rerun the probes. Never commit `.env` or private keys.

## Source of truth

The copied contest artifacts under `1_blueprint/`, `2_system_design/`, and `3_implementation/` are the working implementation references for this repository. `.kiro/contest/pardesk-design` outside this repository is a review copy and is not used for implementation.
