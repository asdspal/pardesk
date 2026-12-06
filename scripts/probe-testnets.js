import { loadLocalEnv, validateTestnetConfig } from "../src/config/testnet.js";

const env = loadLocalEnv();
const result = validateTestnetConfig(env);
const output = {
  status: result.live_ready ? "READY" : "NOT RUN",
  reason: result.live_ready
    ? null
    : "operator role credentials absent or incomplete",
  errors: [...result.errors],
  warnings: [...result.warnings],
  roles: result.roles,
  network: result.network,
  secret_values_logged: false,
  probes: {},
};

async function probeJson(url, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    return { reachable: response.ok, status: response.status };
  } catch (error) {
    return {
      reachable: false,
      error: error.name === "AbortError" ? "timeout" : error.message,
    };
  } finally {
    clearTimeout(timer);
  }
}

const mirror = env.HEDERA_MIRROR_BASE_URL || env.HEDERA_MIRROR_URL;
if (mirror && !mirror.includes("example.invalid")) {
  output.probes.hedera_network = await probeJson(
    `${mirror}/api/v1/network/nodes?limit=1`,
  );
  output.probes.hedera_accounts = {};
  for (const [role, roleInfo] of Object.entries(result.roles)) {
    if (!roleInfo.valid_format || !roleInfo.account_id?.startsWith("0.0."))
      continue;
    output.probes.hedera_accounts[role] = await probeJson(
      `${mirror}/api/v1/accounts/${roleInfo.account_id}`,
    );
  }
} else {
  output.probes.hedera_network = {
    reachable: false,
    skipped: "mirror URL absent",
  };
}

if (env.SEPOLIA_RPC_URL && !env.SEPOLIA_RPC_URL.includes("example.invalid")) {
  try {
    const response = await fetch(env.SEPOLIA_RPC_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "eth_chainId",
        params: [],
      }),
    });
    const body = await response.json();
    const chainId = Number(body.result);
    output.probes.sepolia = { reachable: response.ok, chain_id: chainId };
    if (chainId !== 11155111) output.errors.push("SEPOLIA_RPC_WRONG_CHAIN");
  } catch (error) {
    output.probes.sepolia = { reachable: false, error: error.message };
    output.errors.push("SEPOLIA_RPC_UNREACHABLE");
  }
} else {
  output.probes.sepolia = { reachable: false, skipped: "RPC URL absent" };
}

if (result.live_ready) {
  const hederaAccountFailures = Object.values(
    output.probes.hedera_accounts || {},
  ).filter((probe) => !probe.reachable);
  if (!output.probes.hedera_network?.reachable)
    output.errors.push("HEDERA_MIRROR_UNREACHABLE");
  if (hederaAccountFailures.length)
    output.errors.push("HEDERA_ROLE_ACCOUNT_ACCESS_FAILED");
  if (!output.probes.sepolia?.reachable)
    output.errors.push("SEPOLIA_RPC_UNREACHABLE");
  if (!output.errors.length) output.status = "READY";
}
if (output.errors.length)
  output.status = output.status === "READY" ? "FAIL" : output.status;

console.log(JSON.stringify(output, null, 2));
process.exit(result.errors.length || output.errors.length ? 1 : 0);
