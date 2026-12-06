import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { digest } from "../domain/canonical.js";

function keyFromReference(keyRef) {
  if (!keyRef) throw new Error("SNAPSHOT_KEY_REF_MISSING");
  // testnet-only fixture key derivation: the reference is a label, not a raw key
  return createHash("sha256").update(`pardesk-snapshot:${keyRef}`).digest();
}

export function createEncryptedSnapshot(
  db,
  destinationPath,
  { keyRef = "fixture-snapshot-key" } = {},
) {
  const serialized = db.serialize();
  const key = keyFromReference(keyRef);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(serialized), cipher.final()]);
  const tag = cipher.getAuthTag();
  const envelope = {
    version: 1,
    algorithm: "aes-256-gcm",
    key_ref: keyRef,
    iv: iv.toString("hex"),
    tag: tag.toString("hex"),
    plaintext_sha256: digest(serialized.toString("hex")),
    ciphertext: ciphertext.toString("base64"),
    created_at: new Date().toISOString(),
  };
  writeFileSync(destinationPath, JSON.stringify(envelope));
  return {
    path: destinationPath,
    plaintext_sha256: envelope.plaintext_sha256,
    bytes: ciphertext.length,
  };
}

export function restoreEncryptedSnapshot(
  snapshotPath,
  { keyRef = "fixture-snapshot-key" } = {},
) {
  const envelope = JSON.parse(readFileSync(snapshotPath, "utf8"));
  if (envelope.version !== 1 || envelope.algorithm !== "aes-256-gcm") {
    throw new Error("SNAPSHOT_ENVELOPE_UNSUPPORTED");
  }
  const key = keyFromReference(keyRef);
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(envelope.iv, "hex"),
  );
  decipher.setAuthTag(Buffer.from(envelope.tag, "hex"));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(envelope.ciphertext, "base64")),
    decipher.final(),
  ]);
  if (digest(plaintext.toString("hex")) !== envelope.plaintext_sha256) {
    throw new Error("SNAPSHOT_DIGEST_MISMATCH");
  }
  return plaintext;
}
