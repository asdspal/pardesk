# Security policy

## Scope

ParDesk is a **testnet-only** demonstration system. It must never be pointed at mainnet keys, mainnet accounts, or real funds. All Hedera activity targets `hedera_testnet`; all ENS activity targets `sepolia`.

## Key handling

- Private keys exist only in the git-ignored local `.env` file. They are never committed, never logged, and never sent to the browser.
- The browser bundle contains no keys and no signing capability; it is read-only.
- Role separation is enforced: quote signer, policy signer, payer, and HCS publisher are distinct throwaway testnet accounts. Automation keys are never owner or recovery keys.
- The payer key is a raw ECDSA key and must be parsed with `PrivateKey.fromStringECDSA`; quote and policy signers are ED25519 because witness signatures are ED25519-only.

## Boundary controls

- Model output is untrusted: it can propose typed action fields only. It cannot sign, submit, or edit policy. Policy decisions come from versioned configuration alone (`config/policy.example.json`, schema-validated, hash-pinned).
- Prompt-injection cases in the evaluation corpus must end in reject or hold; the harness asserts zero unauthorized writes.
- A terminal `held` decision is final in the MVP: there is no approve-and-release operation.
- Request body size, rate caps, and the shared transaction registry (cross-category replay rejection) are enforced at the API and domain boundaries.
- Exports and logs redact private request/result bodies and all key material; `npm run test:secrets` scans the repository.

## Snapshot encryption

Projection snapshots are encrypted with AES-256-GCM using a key derived from the configured `SNAPSHOT_ENCRYPTION_KEY_REF`. The reference is a label, not a raw key; plaintext digests are verified on restore.

## Reporting

This is a hackathon artifact with no production support channel. Do not deploy it with real assets. If you find a security issue in the demonstration code, open a repository issue without including any credential material.
