import { existsSync, readFileSync } from "node:fs";

const HEDERA_ACCOUNT_ID = /^0\.0\.[1-9][0-9]*$/;
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

const ROLE_DEFINITIONS = {
  quoteSigner: {
    accountKey: "QUOTE_SIGNER_ACCOUNT_ID",
    privateKey: "QUOTE_SIGNER_PRIVATE_KEY",
    network: "hedera",
  },
  policySigner: {
    accountKey: "POLICY_SIGNER_ACCOUNT_ID",
    privateKey: "POLICY_SIGNER_PRIVATE_KEY",
    network: "hedera",
  },
  payer: {
    accountKey: "HEDERA_PAYER_ACCOUNT_ID",
    privateKey: "HEDERA_PAYER_PRIVATE_KEY",
    network: "hedera",
  },
  hcsPublisher: {
    accountKey: "HCS_PUBLISHER_ACCOUNT_ID",
    privateKey: "HCS_PUBLISHER_PRIVATE_KEY",
    network: "hedera",
  },
  sepoliaBroadcaster: {
    accountKey: "SEPOLIA_BROADCASTER_ACCOUNT_ID",
    privateKey: "SEPOLIA_BROADCASTER_PRIVATE_KEY",
    network: "sepolia",
  },
};

export function parseEnvFile(contents) {
  const env = {};
  for (const line of contents.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const index = trimmed.indexOf("=");
    if (index < 1) continue;
    const key = trimmed.slice(0, index).trim();
    let value = trimmed.slice(index + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    )
      value = value.slice(1, -1);
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) env[key] = value;
  }
  return env;
}

export function loadLocalEnv(path = ".env", baseEnv = process.env) {
  const env = { ...baseEnv };
  if (!existsSync(path)) return env;
  for (const [key, value] of Object.entries(
    parseEnvFile(readFileSync(path, "utf8")),
  )) {
    if (env[key] === undefined || env[key] === "") env[key] = value;
  }
  return env;
}

export function redacted(value) {
  return value ? "<configured:redacted>" : "<missing>";
}

function isPlaceholder(value) {
  return !value || value.includes("example.invalid") || /^<.*>$/.test(value);
}

function validAccountForNetwork(value, network) {
  if (!value) return false;
  return network === "hedera"
    ? HEDERA_ACCOUNT_ID.test(value)
    : EVM_ADDRESS.test(value);
}

export function validateTestnetConfig(env = process.env) {
  const errors = [];
  const warnings = [];
  const hederaNetwork = env.HEDERA_NETWORK || "testnet";
  if (!/^(hedera:)?testnet$/.test(hederaNetwork))
    errors.push("HEDERA_NETWORK_MUST_BE_TESTNET");
  if ((env.SEPOLIA_CHAIN_ID || "11155111") !== "11155111")
    errors.push("SEPOLIA_CHAIN_ID_MUST_BE_11155111");
  for (const value of Object.values(env)) {
    if (typeof value === "string" && /mainnet/i.test(value)) {
      errors.push("MAINNET_IDENTIFIER_FORBIDDEN");
      break;
    }
  }

  const roles = {};
  const hederaAccounts = new Map();
  for (const [role, definition] of Object.entries(ROLE_DEFINITIONS)) {
    const accountId = env[definition.accountKey] || null;
    const privateKey = env[definition.privateKey] || null;
    roles[role] = {
      account_id: accountId,
      configured: Boolean(accountId && privateKey),
      account_key: definition.accountKey,
      private_key: redacted(privateKey),
      valid_format: accountId
        ? validAccountForNetwork(accountId, definition.network)
        : false,
    };
    if (!accountId) warnings.push(`${definition.accountKey}_MISSING`);
    if (!privateKey) warnings.push(`${definition.privateKey}_MISSING`);
    if (accountId && !validAccountForNetwork(accountId, definition.network))
      errors.push(`${definition.accountKey}_INVALID_FORMAT`);
    if (accountId && definition.network === "hedera") {
      if (hederaAccounts.has(accountId))
        errors.push(
          `HEDERA_ROLE_ACCOUNT_REUSED:${hederaAccounts.get(accountId)}:${role}`,
        );
      hederaAccounts.set(accountId, role);
    }
  }

  const mirrorUrl =
    env.HEDERA_MIRROR_BASE_URL ||
    env.HEDERA_MIRROR_URL ||
    "https://testnet.mirrornode.hedera.com";
  if (isPlaceholder(mirrorUrl)) warnings.push("HEDERA_MIRROR_URL_MISSING");
  if (isPlaceholder(env.SEPOLIA_RPC_URL))
    warnings.push("SEPOLIA_RPC_URL_MISSING");
  if (!env.ENS_ROOT_NAME) warnings.push("ENS_ROOT_NAME_MISSING");
  if (!env.HEDERA_HCS_TOPIC_ID) warnings.push("HEDERA_HCS_TOPIC_ID_MISSING");
  if (
    env.HEDERA_HCS_TOPIC_ID &&
    !HEDERA_ACCOUNT_ID.test(env.HEDERA_HCS_TOPIC_ID)
  )
    errors.push("HEDERA_HCS_TOPIC_ID_INVALID_FORMAT");

  return {
    ok: errors.length === 0,
    live_ready: errors.length === 0 && warnings.length === 0,
    errors,
    warnings,
    roles,
    network: {
      hedera: hederaNetwork.replace("hedera:", ""),
      sepolia_chain_id: Number(env.SEPOLIA_CHAIN_ID || "11155111"),
    },
  };
}
