import { encodeFunctionData, decodeFunctionResult, encodePacked } from "viem";

export const QUOTER_ABI = [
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

export const ROUTER_ABI = [
  {
    type: "function",
    name: "exactInput",
    stateMutability: "payable",
    inputs: [
      {
        name: "params",
        type: "tuple",
        components: [
          { name: "path", type: "bytes" },
          { name: "recipient", type: "address" },
          { name: "deadline", type: "uint256" },
          { name: "amountIn", type: "uint256" },
          { name: "amountOutMinimum", type: "uint256" },
        ],
      },
    ],
    outputs: [{ name: "amountOut", type: "uint256" }],
  },
  {
    type: "function",
    name: "refundETH",
    stateMutability: "payable",
    inputs: [],
    outputs: [],
  },
  {
    type: "function",
    name: "multicall",
    stateMutability: "payable",
    inputs: [{ name: "data", type: "bytes[]" }],
    outputs: [{ name: "results", type: "bytes[]" }],
  },
];

export function hederaIdToEvmAddress(id) {
  const [shard, realm, num] = String(id)
    .split(".")
    .map((part) => BigInt(part));
  if (shard !== 0n || realm !== 0n)
    throw new Error(`unsupported shard/realm in ${id}`);
  return `0x${num.toString(16).padStart(40, "0")}`;
}

export function encodeV2Path(tokenIds, fees) {
  if (tokenIds.length !== fees.length + 1)
    throw new Error("PATH_LENGTH_MISMATCH");
  const types = [];
  const values = [];
  tokenIds.forEach((token, index) => {
    types.push("address");
    values.push(hederaIdToEvmAddress(token));
    if (index < fees.length) {
      types.push("uint24");
      values.push(fees[index]);
    }
  });
  return encodePacked(types, values);
}

export function encodeQuoteCalldata(path, amountIn) {
  return encodeFunctionData({
    abi: QUOTER_ABI,
    functionName: "quoteExactInput",
    args: [path, BigInt(amountIn)],
  });
}

export function decodeQuoteResult(data) {
  const [
    amountOut,
    sqrtPriceX96AfterList,
    initializedTicksCrossedList,
    gasEstimate,
  ] = decodeFunctionResult({
    abi: QUOTER_ABI,
    functionName: "quoteExactInput",
    data,
  });
  return {
    amount_out: amountOut.toString(),
    sqrt_price_x96_after: sqrtPriceX96AfterList.map((value) =>
      value.toString(),
    ),
    initialized_ticks_crossed: initializedTicksCrossedList.map((value) =>
      Number(value),
    ),
    gas_estimate: gasEstimate.toString(),
  };
}

export function encodeExactInputCalldata({
  path,
  recipient,
  deadline,
  amountIn,
  amountOutMinimum,
}) {
  return encodeFunctionData({
    abi: ROUTER_ABI,
    functionName: "exactInput",
    args: [
      {
        path,
        recipient,
        deadline: BigInt(deadline),
        amountIn: BigInt(amountIn),
        amountOutMinimum: BigInt(amountOutMinimum),
      },
    ],
  });
}

export function encodeSwapMulticall({
  path,
  recipient,
  deadline,
  amountIn,
  amountOutMinimum,
}) {
  const swapEncoded = encodeExactInputCalldata({
    path,
    recipient,
    deadline,
    amountIn,
    amountOutMinimum,
  });
  const refundEncoded = encodeFunctionData({
    abi: ROUTER_ABI,
    functionName: "refundETH",
    args: [],
  });
  return encodeFunctionData({
    abi: ROUTER_ABI,
    functionName: "multicall",
    args: [[swapEncoded, refundEncoded]],
  });
}

export function createSaucerswapRestClient({
  baseUrl = "https://test-api.saucerswap.finance",
  fetchImpl = fetch,
  timeoutMs = 8000,
} = {}) {
  async function listPools() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(`${baseUrl}/v2/pools`, {
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`pool list http ${response.status}`);
      const pools = await response.json();
      if (!Array.isArray(pools)) throw new Error("pool list shape invalid");
      return pools;
    } finally {
      clearTimeout(timer);
    }
  }
  async function findPool({ tokenA, tokenB, fee }) {
    const pools = await listPools();
    const match = pools.find((pool) => {
      const ids = [pool.tokenA?.id, pool.tokenB?.id].sort();
      const wanted = [tokenA, tokenB].sort();
      return (
        ids[0] === wanted[0] &&
        ids[1] === wanted[1] &&
        (fee === undefined || pool.fee === fee)
      );
    });
    return match || null;
  }
  return { listPools, findPool };
}

export function createQuoterClient({
  rpcUrl = "https://testnet.hashio.io/api",
  quoterId = "0.0.1390002",
  fetchImpl = fetch,
  timeoutMs = 8000,
} = {}) {
  const to = hederaIdToEvmAddress(quoterId);
  async function quoteExactInput({ path, amountIn }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "eth_call",
          params: [{ to, data: encodeQuoteCalldata(path, amountIn) }, "latest"],
        }),
      });
      const body = await response.json();
      if (body.error)
        throw new Error(`rpc error ${body.error.code}: ${body.error.message}`);
      if (!body.result || body.result === "0x")
        throw new Error("empty quote result");
      return decodeQuoteResult(body.result);
    } finally {
      clearTimeout(timer);
    }
  }
  return { quoteExactInput };
}
