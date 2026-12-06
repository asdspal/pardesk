import { request } from "undici";
import { encodeFunctionData, decodeFunctionResult } from "viem";

const QUOTER_ABI = [
  {
    type: "function",
    name: "quoteExactInput",
    stateMutability: "nonpayable",
    inputs: [
      { name: "path", type: "bytes" },
      { name: "amountIn", type: "uint256" },
    ],
    outputs: [
      { name: "amountOut", type: "uint256" },
      { name: "sqrtPriceX96AfterList", type: "uint160[]" },
      { name: "initializedTicksCrossedList", type: "uint32[]" },
      { name: "gasEstimate", type: "uint256" },
    ],
  },
];

function hederaIdToEvmAddress(id) {
  const [shard, realm, num] = id.split(".").map((part) => BigInt(part));
  if (shard !== 0n || realm !== 0n)
    throw new Error(`unsupported shard/realm in ${id}`);
  return `0x${num.toString(16).padStart(40, "0")}`;
}

function unavailable(check, reason, extra = {}) {
  return { status: "unavailable", reason, live: false, ...extra };
}

async function fetchJson(url, options = {}) {
  const response = await request(url, {
    method: options.method || "GET",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: options.body ? JSON.stringify(options.body) : undefined,
    headersTimeout: 8000,
    bodyTimeout: 8000,
  });
  const text = await response.body.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = { parse_error: true, text_prefix: text.slice(0, 160) };
  }
  return { statusCode: response.statusCode, body };
}

async function main() {
  if (!process.argv.includes("--read-only")) {
    console.error("refusing to run venue probe without --read-only");
    process.exit(2);
  }

  const mirrorBase =
    process.env.HEDERA_MIRROR_BASE_URL ||
    "https://testnet.mirrornode.hedera.com";
  const restBase =
    process.env.SAUCERSWAP_REST_BASE_URL ||
    "https://test-api.saucerswap.finance";
  const jsonRpcUrl =
    process.env.HEDERA_JSON_RPC_URL || "https://testnet.hashio.io/api";
  const quoterId = process.env.SAUCERSWAP_V2_QUOTER_ID || "0.0.1390002";
  const result = {
    generated_at: new Date().toISOString(),
    read_only: true,
    live: false,
    transaction_submitted: false,
    networks: {
      hedera: "testnet",
      saucerswap: "testnet",
    },
    endpoints: {
      mirror: mirrorBase,
      saucerswap_rest: restBase,
      json_rpc: jsonRpcUrl,
      quoter_id: quoterId,
    },
    checks: {},
  };

  try {
    const nodes = await fetchJson(`${mirrorBase}/api/v1/network/nodes?limit=1`);
    result.checks.hedera_mirror =
      nodes.statusCode === 200
        ? { status: "ok", status_code: nodes.statusCode, live: false }
        : unavailable(
            "hedera mirror reachability returned non-200",
            `HTTP ${nodes.statusCode}`,
          );
  } catch (error) {
    result.checks.hedera_mirror = unavailable(
      "hedera mirror reachability",
      error.message,
    );
  }

  let selectedPool = null;
  try {
    const poolsResponse = await fetchJson(`${restBase}/v2/pools`);
    const pools = Array.isArray(poolsResponse.body)
      ? poolsResponse.body
      : poolsResponse.body?.pools;
    if (
      poolsResponse.statusCode === 200 &&
      Array.isArray(pools) &&
      pools.length > 0
    ) {
      selectedPool =
        pools.find((pool) => BigInt(pool.liquidity || "0") > 0n) || pools[0];
      result.checks.saucerswap_pools = {
        status: "ok",
        count: pools.length,
        selected_pool_id: selectedPool.id,
        selected_contract_id: selectedPool.contractId,
        token_a: selectedPool.tokenA?.id,
        token_b: selectedPool.tokenB?.id,
        live: false,
      };
    } else {
      result.checks.saucerswap_pools = unavailable(
        "SaucerSwap testnet pool list",
        `HTTP ${poolsResponse.statusCode}`,
      );
    }
  } catch (error) {
    result.checks.saucerswap_pools = unavailable(
      "SaucerSwap testnet pool list",
      error.message,
    );
  }

  if (selectedPool) {
    try {
      const tokenIn = hederaIdToEvmAddress(selectedPool.tokenA.id);
      const tokenOut = hederaIdToEvmAddress(selectedPool.tokenB.id);
      const fee = Number(selectedPool.fee).toString(16).padStart(6, "0");
      const path = `0x${tokenIn.slice(2)}${fee}${tokenOut.slice(2)}`;
      const decimals = BigInt(selectedPool.tokenA.decimals ?? 8);
      const amountIn = 10n ** decimals;
      const data = encodeFunctionData({
        abi: QUOTER_ABI,
        functionName: "quoteExactInput",
        args: [path, amountIn],
      });
      const rpc = await fetchJson(jsonRpcUrl, {
        method: "POST",
        body: {
          jsonrpc: "2.0",
          id: 1,
          method: "eth_call",
          params: [{ to: hederaIdToEvmAddress(quoterId), data }, "latest"],
        },
      });
      if (
        rpc.statusCode === 200 &&
        rpc.body?.result &&
        rpc.body.result !== "0x"
      ) {
        const decoded = decodeFunctionResult({
          abi: QUOTER_ABI,
          functionName: "quoteExactInput",
          data: rpc.body.result,
        });
        result.checks.quoter_v2 = {
          status: "ok",
          amount_in: amountIn.toString(),
          amount_out: decoded[0].toString(),
          gas_estimate: decoded[3].toString(),
          path,
          live: false,
        };
      } else {
        result.checks.quoter_v2 = unavailable(
          "QuoterV2 JSON-RPC eth_call",
          rpc.body?.error?.message || `HTTP ${rpc.statusCode}`,
          { status_code: rpc.statusCode },
        );
      }
    } catch (error) {
      result.checks.quoter_v2 = unavailable(
        "QuoterV2 JSON-RPC eth_call",
        error.message,
      );
    }
  } else {
    result.checks.quoter_v2 = unavailable(
      "QuoterV2 JSON-RPC eth_call",
      "no pool selected",
    );
  }

  result.overall = Object.values(result.checks).every(
    (check) => check.status === "ok",
  )
    ? "available_read_only"
    : "explicitly_unavailable";
  result.live_defi_claim_blocked = result.overall !== "available_read_only";
  console.log(JSON.stringify(result, null, 2));
}

main().catch((error) => {
  console.error(
    JSON.stringify(
      {
        generated_at: new Date().toISOString(),
        read_only: true,
        live: false,
        transaction_submitted: false,
        overall: "explicitly_unavailable",
        error: error.message,
      },
      null,
      2,
    ),
  );
  process.exit(0);
});
