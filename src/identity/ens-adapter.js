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
import { namehash, normalize, packetToBytes } from "viem/ens";

export const ENS_V2_RESOLVER_ABI = parseAbi([
  "function setText(bytes name, string key, string value)",
]);
export const ENS_V1_RESOLVER_ABI = parseAbi([
  "function setText(bytes32 node, string key, string value)",
]);
export const ENS_MULTICALL_ABI = parseAbi([
  "function multicall(bytes[] data) returns (bytes[])",
]);
export const ENS_INTERFACE_ABI = parseAbi([
  "function supportsInterface(bytes4 interfaceId) view returns (bool)",
]);
export const ENS_V2_TEXT_WRITE_INTERFACE = "0xc7279f88";
export const ENS_V1_TEXT_WRITE_INTERFACE = "0x59d1d43c";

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

function validateTextRecord(key, value) {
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
}

export function encodeSetTextRecord(
  name,
  key,
  value,
  writeInterface = ENS_V2_TEXT_WRITE_INTERFACE,
) {
  validateTextRecord(key, value);
  const normalized = normalizeEnsName(name);
  if (writeInterface === ENS_V1_TEXT_WRITE_INTERFACE) {
    return encodeFunctionData({
      abi: ENS_V1_RESOLVER_ABI,
      functionName: "setText",
      args: [namehash(normalized), key, value],
    });
  }
  if (writeInterface !== ENS_V2_TEXT_WRITE_INTERFACE) {
    const error = new Error("unsupported ENS resolver text-write interface");
    error.reasonCode = "ENS_RESOLVER_INTERFACE_UNSUPPORTED";
    throw error;
  }
  return encodeFunctionData({
    abi: ENS_V2_RESOLVER_ABI,
    functionName: "setText",
    args: [dnsEncodeName(normalized), key, value],
  });
}

export async function detectTextWriteInterface(publicClient, resolverAddress) {
  for (const interfaceId of [
    ENS_V2_TEXT_WRITE_INTERFACE,
    ENS_V1_TEXT_WRITE_INTERFACE,
  ]) {
    const supported = await publicClient.readContract({
      address: resolverAddress,
      abi: ENS_INTERFACE_ABI,
      functionName: "supportsInterface",
      args: [interfaceId],
    });
    if (supported) return interfaceId;
  }
  const error = new Error(
    "resolver does not advertise a supported text-write interface",
  );
  error.reasonCode = "ENS_RESOLVER_INTERFACE_UNSUPPORTED";
  throw error;
}

export function encodeTextRecordBatch(
  name,
  records,
  writeInterface = ENS_V2_TEXT_WRITE_INTERFACE,
) {
  const entries = Object.entries(records);
  if (!entries.length) {
    const error = new Error("at least one ENS record is required");
    error.reasonCode = "ENS_RECORD_BATCH_EMPTY";
    throw error;
  }
  return entries.map(([key, value]) =>
    encodeSetTextRecord(name, key, value, writeInterface),
  );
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
  publicClient,
  walletClient,
  resolverAddress,
  name,
  records,
}) {
  const writeInterface = await detectTextWriteInterface(
    publicClient,
    resolverAddress,
  );
  const calls = encodeTextRecordBatch(name, records, writeInterface);
  const normalized = normalizeEnsName(name);
  if (calls.length === 1) {
    const [key, value] = Object.entries(records)[0];
    const legacy = writeInterface === ENS_V1_TEXT_WRITE_INTERFACE;
    return walletClient.writeContract({
      address: resolverAddress,
      abi: legacy ? ENS_V1_RESOLVER_ABI : ENS_V2_RESOLVER_ABI,
      functionName: "setText",
      args: legacy
        ? [namehash(normalized), key, value]
        : [dnsEncodeName(normalized), key, value],
    });
  }
  return walletClient.writeContract({
    address: resolverAddress,
    abi: ENS_MULTICALL_ABI,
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
  const deadline =
    Date.now() + Math.max(30_000, requiredConfirmations * 15_000);
  let latest;
  let confirmations;
  do {
    latest = await publicClient.getBlockNumber();
    confirmations = Number(latest - receipt.blockNumber) + 1;
    if (confirmations >= requiredConfirmations) break;
    await new Promise((resolve) => setTimeout(resolve, 5000));
  } while (Date.now() < deadline);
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
