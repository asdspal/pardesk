import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  http,
  parseAbi,
  toHex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { normalize, packetToBytes } from "viem/ens";

export const ENS_V2_RESOLVER_ABI = parseAbi([
  "function setText(bytes name, string key, string value)",
  "function multicall(bytes[] data) returns (bytes[])",
]);

export function assertSepoliaChain(chainId) {
  if (Number(chainId) !== 11155111) {
    const error = new Error(
      "ENS adapter is restricted to Sepolia chain id 11155111",
    );
    error.reasonCode = "SEPOLIA_CHAIN_ID_MISMATCH";
    throw error;
  }
  return true;
}

export function normalizeEnsName(name) {
  if (!name || typeof name !== "string") {
    const error = new Error("ENS name is required");
    error.reasonCode = "ENS_NAME_REQUIRED";
    throw error;
  }
  return normalize(name);
}

export function dnsEncodeName(name) {
  return toHex(packetToBytes(normalizeEnsName(name)));
}

export function createSepoliaReadClient(rpcUrl = process.env.SEPOLIA_RPC_URL) {
  if (!rpcUrl || rpcUrl.includes("example.invalid")) {
    const error = new Error(
      "Sepolia RPC is unavailable; ENS live read-back is NOT RUN",
    );
    error.reasonCode = "SEPOLIA_RPC_UNAVAILABLE";
    throw error;
  }
  return createPublicClient({ chain: sepolia, transport: http(rpcUrl) });
}

export function createSepoliaWalletClient({ rpcUrl, privateKey }) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(privateKey || "")) {
    const error = new Error(
      "Sepolia broadcaster private key is absent or malformed",
    );
    error.reasonCode = "SEPOLIA_BROADCASTER_KEY_INVALID";
    throw error;
  }
  return createWalletClient({
    account: privateKeyToAccount(privateKey),
    chain: sepolia,
    transport: http(rpcUrl),
  });
}

const TEXT_WRITABLE_RECORD_KEYS = new Set([
  "agent-context",
  "agent-endpoint[a2a]",
]);

export function encodeSetTextRecord(name, key, value) {
  if (!TEXT_WRITABLE_RECORD_KEYS.has(key)) {
    const error = new Error(`identity record key ${key} is not allowlisted`);
    error.reasonCode = "IDENTITY_RECORD_KEY_NOT_ALLOWLISTED";
    throw error;
  }
  if (typeof value !== "string" || value.length === 0) {
    const error = new Error("identity record value must be non-empty");
    error.reasonCode = "IDENTITY_RECORD_VALUE_EMPTY";
    throw error;
  }
  if (key.startsWith("agent-endpoint")) {
    try {
      const url = new URL(value);
      if (!url.protocol || !url.host) throw new Error("invalid endpoint URL");
    } catch {
      const error = new Error("agent endpoint record must be a valid URL");
      error.reasonCode = "IDENTITY_ENDPOINT_INVALID";
      throw error;
    }
  }
  return encodeFunctionData({
    abi: ENS_V2_RESOLVER_ABI,
    functionName: "setText",
    args: [dnsEncodeName(name), key, value],
  });
}

export function encodeTextRecordBatch(name, records) {
  const entries = Object.entries(records);
  if (!entries.length) {
    const error = new Error("at least one ENS record is required");
    error.reasonCode = "ENS_RECORD_BATCH_EMPTY";
    throw error;
  }
  return entries.map(([key, value]) => encodeSetTextRecord(name, key, value));
}

export async function discoverWritableResolver(publicClient, name) {
  const normalized = normalizeEnsName(name);
  const address = await publicClient.getEnsResolver({ name: normalized });
  if (!address) {
    const error = new Error(`No resolver is set for ${normalized}`);
    error.reasonCode = "ENS_RESOLVER_UNAVAILABLE";
    throw error;
  }
  return address;
}

export async function publishTextRecords({
  walletClient,
  resolverAddress,
  name,
  records,
}) {
  const calls = encodeTextRecordBatch(name, records);
  const normalized = normalizeEnsName(name);
  if (calls.length === 1) {
    const [key, value] = Object.entries(records)[0];
    return walletClient.writeContract({
      address: resolverAddress,
      abi: ENS_V2_RESOLVER_ABI,
      functionName: "setText",
      args: [dnsEncodeName(normalized), key, value],
    });
  }
  return walletClient.writeContract({
    address: resolverAddress,
    abi: ENS_V2_RESOLVER_ABI,
    functionName: "multicall",
    args: [calls],
  });
}

export async function readTextRecords(publicClient, name, keys) {
  const normalized = normalizeEnsName(name);
  const values = {};
  for (const key of keys) {
    values[key] = await publicClient.getEnsText({ name: normalized, key });
  }
  return values;
}

export async function verifyPublication(
  publicClient,
  txHash,
  requiredConfirmations = 2,
) {
  const receipt = await publicClient.waitForTransactionReceipt({
    hash: txHash,
  });
  if (receipt.status !== "success") {
    const error = new Error("ENS publication transaction reverted");
    error.reasonCode = "ENS_PUBLICATION_REVERTED";
    throw error;
  }
  const latest = await publicClient.getBlockNumber();
  const confirmations = Number(latest - receipt.blockNumber) + 1;
  return {
    tx_ref: txHash,
    block_number: Number(receipt.blockNumber),
    block_hash: receipt.blockHash,
    confirmations,
    confirmed: confirmations >= requiredConfirmations,
  };
}

export async function assertBlockNotReorganized(
  publicClient,
  blockNumber,
  expectedBlockHash,
) {
  const block = await publicClient.getBlock({
    blockNumber: BigInt(blockNumber),
  });
  if (block.hash !== expectedBlockHash) {
    const error = new Error(
      "ENS publication block hash changed; treating read-back as stale",
    );
    error.reasonCode = "ENS_REORG_INVALIDATED";
    throw error;
  }
  return true;
}
