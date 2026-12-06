import {
  createQuoterClient,
  createSaucerswapRestClient,
  encodeV2Path,
} from "../src/defi/saucerswap.js";
import { computeSignal } from "../src/defi/signal.js";

async function main() {
  const restBase =
    process.env.SAUCERSWAP_REST_BASE_URL ||
    "https://test-api.saucerswap.finance";
  const rpcUrl =
    process.env.HEDERA_JSON_RPC_URL || "https://testnet.hashio.io/api";
  const quoterId = process.env.SAUCERSWAP_V2_QUOTER_ID || "0.0.1390002";
  const tokenIn = process.env.WHBAR_TOKEN_ID || "0.0.15058";
  const tokenOut = process.env.SAUCE_TOKEN_ID || "0.0.1183558";
  const result = {
    generated_at: new Date().toISOString(),
    read_only: true,
    live: false,
    transaction_submitted: false,
    endpoints: { rest: restBase, json_rpc: rpcUrl, quoter_id: quoterId },
    pair: { token_in: tokenIn, token_out: tokenOut, fee: 3000 },
  };
  try {
    const rest = createSaucerswapRestClient({ baseUrl: restBase });
    const pool = await rest.findPool({
      tokenA: tokenIn,
      tokenB: tokenOut,
      fee: 3000,
    });
    if (!pool) {
      result.status = "UNAVAILABLE";
      result.reason = "WHBAR/SAUCE V2 pool not found in REST pool list";
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    result.pool = {
      contract_id: pool.contractId,
      fee: pool.fee,
      liquidity: pool.liquidity,
      amount_a: pool.amountA,
      amount_b: pool.amountB,
      tick_current: pool.tickCurrent,
    };
    const amountIn = "1000000";
    const path = encodeV2Path([tokenIn, tokenOut], [3000]);
    const quoter = createQuoterClient({ rpcUrl, quoterId });
    const quote = await quoter.quoteExactInput({ path, amountIn });
    result.quote = { amount_in: amountIn, ...quote };
    const priceA = Number(pool.amountB) / Number(pool.amountA);
    const observation = {
      price: String(priceA),
      observed_at: new Date().toISOString(),
      source: "saucerswap_rest",
    };
    const reference = {
      price: String(priceA * 1.01),
      observed_at: observation.observed_at,
      source: "saucerswap_rest",
    };
    const signal = computeSignal({
      pair: { token_in: tokenIn, token_out: tokenOut },
      direction: "buy",
      reference,
      current: observation,
      config: {
        allowed_pairs: [{ token_in: tokenIn, token_out: tokenOut }],
        allowed_directions: ["buy", "sell"],
        source_freshness_seconds: 60,
        signal_crossing_bps: 25,
        max_amount_minor: "1000000",
      },
    });
    result.signal_check = {
      state: signal.state,
      movement_bps: signal.movement_bps,
      note: "reference is synthetic 1% for adapter wiring verification only",
    };
    result.status = "READY";
  } catch (error) {
    result.status = "UNAVAILABLE";
    result.reason = error.message;
  }
  console.log(JSON.stringify(result, null, 2));
}

main().catch((error) => {
  console.error(
    JSON.stringify({
      status: "ERROR",
      reason: error.message,
      live: false,
      transaction_submitted: false,
    }),
  );
  process.exit(1);
});
