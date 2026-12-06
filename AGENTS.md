# ParDesk agent notes

- Use Node 24.x for verification. In this workspace, `.toolchain/node24/bin` contains the provisioned runtime.
- `.env` is git-ignored and must never be committed. Browser code must never receive private keys.
- Hedera private-key parsing must be explicit: raw 64-character/`0x` ECDSA keys require `PrivateKey.fromStringECDSA`; DER-encoded keys require `PrivateKey.fromStringDer`. Do not rely on generic `PrivateKey.fromString` for operator/payer keys because a raw ECDSA key can be misclassified as ED25519 and produce `INVALID_SIGNATURE`.
- Browser-heavy integration tests can overwhelm this workstation when every Vitest worker launches Chrome concurrently. If the default integration run times out in browser startup, verify with `npm run test:integration -- --maxWorkers=4` and record that command honestly in evidence.
- Standard verification: `npm run lint`, `npm run format:check`, `npm test -- --run`, integration tests, and `npm run test:secrets`.
