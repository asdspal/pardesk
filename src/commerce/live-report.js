import {
  createQuoterClient,
  createSaucerswapRestClient,
  encodeV2Path,
} from "../defi/saucerswap.js";
import { digest } from "../domain/canonical.js";

// Builds the A-005 SaucerSwap pool risk and quote report from live testnet
// sources: SaucerSwap REST (pool + reserves) and QuoterV2 over JSON-RPC.
// Independently re-queries the quote and requires agreement within tolerance.
export async function buildLivePoolReport({
  tokenIn,
  tokenOut,
  tradeSizeMinor,
  fee = 3000,
  toleranceBps = 1,
  restClient = createSaucerswapRestClient(),
  quoterClient = createQuoterClient(),
  now = () => new Date().toISOString(),
}) {
  const requestedAt = now();
  const pool = await restClient.findPool({
    tokenA: tokenIn,
    tokenB: tokenOut,
    fee,
  });
  if (!pool) {
    const error = new Error(
      `no live V2 pool for ${tokenIn}/${tokenOut} fee ${fee}`,
    );
    error.reasonCode = "POOL_UNAVAILABLE";
    throw error;
  }
  const path = encodeV2Path([tokenIn, tokenOut], [fee]);
  const first = await quoterClient.quoteExactInput({
    path,
    amountIn: tradeSizeMinor,
  });
  const requery = await quoterClient.quoteExactInput({
    path,
    amountIn: tradeSizeMinor,
  });

  const a = BigInt(first.amount_out);
  const b = BigInt(requery.amount_out);
  const diffBps = a === 0n ? 0 : Number(((a > b ? a - b : b - a) * 10000n) / a);
  const withinTolerance = diffBps <= toleranceBps;

  // price impact: compare execution price against a minimal-probe spot price
  const probe = await quoterClient.quoteExactInput({ path, amountIn: "1" });
  const execOutPerUnit = Number(first.amount_out) / Number(tradeSizeMinor);
  const spotOutPerUnit = Number(probe.amount_out);
  const impactBps =
    spotOutPerUnit > 0
      ? Math.max(0, Math.round((1 - execOutPerUnit / spotOutPerUnit) * 10000))
      : 0;

  const canonical = {
    pool_id: pool.contractId,
    fee,
    reserves: {
      token_in: tokenIn === pool.tokenA?.id ? pool.amountA : pool.amountB,
      token_out: tokenIn === pool.tokenA?.id ? pool.amountB : pool.amountA,
    },
    quote: {
      amount_in: String(tradeSizeMinor),
      amount_out: first.amount_out,
    },
    estimated_price_impact_bps: impactBps,
    token_in: tokenIn,
    token_out: tokenOut,
    requested_at: requestedAt,
  };
  return {
    canonical,
    result_sha256: digest(canonical),
    observation: {
      fresh: withinTolerance,
      requeried: true,
      within_tolerance: withinTolerance,
      diff_bps: diffBps,
      source_block_reference: `quoter:${pool.contractId}`,
      observed_at: now(),
    },
    data_timestamp: requestedAt,
    sources: {
      rest_pool: `https://test-api.saucerswap.finance/v2/pools`,
      rpc_quote: "quoterV2 eth_call",
      pool_contract: pool.contractId,
    },
  };
}
