import { describe, expect, it } from "vitest";
import { computeSignal, priceMovementBps } from "../src/defi/signal.js";
import { encodeFunctionResult } from "viem";
import {
  QUOTER_ABI,
  createQuoterClient,
  createSaucerswapRestClient,
  encodeQuoteCalldata,
  encodeV2Path,
  hederaIdToEvmAddress,
} from "../src/defi/saucerswap.js";

const config = {
  allowed_pairs: [{ token_in: "0.0.15058", token_out: "0.0.1183558" }],
  allowed_directions: ["buy", "sell"],
  source_freshness_seconds: 60,
  signal_crossing_bps: 25,
  max_amount_minor: "1000000",
};
const pair = { token_in: "0.0.15058", token_out: "0.0.1183558" };
const now = "2026-12-06T12:00:00.000Z";
const fresh = (price, source = "saucerswap_rest") => ({
  price,
  observed_at: "2026-12-06T11:59:50.000Z",
  source,
});

describe("fresh market signal", () => {
  it("proposes a policy-capped action when a fresh signal crosses the threshold", () => {
    const signal = computeSignal({
      pair,
      direction: "buy",
      reference: fresh("100"),
      current: fresh("101"),
      config,
      now,
    });
    expect(signal.state).toBe("crossed");
    expect(signal.movement_bps).toBe(100);
    expect(signal.proposal.action_type).toBe("defi_swap");
    expect(signal.proposal.amount_minor).toBe("1000000");
    expect(signal.proposal.token_in).toBe(pair.token_in);
  });

  it("returns a terminal hold below the threshold", () => {
    const signal = computeSignal({
      pair,
      direction: "buy",
      reference: fresh("100"),
      current: fresh("100.1"),
      config,
      now,
    });
    expect(signal.state).toBe("below_threshold");
    expect(signal.terminal).toBe("hold");
    expect(signal.proposal).toBeNull();
  });

  it("returns a terminal hold for stale source observations", () => {
    const stale = {
      price: "101",
      observed_at: "2026-12-06T11:58:59.000Z",
      source: "saucerswap_rest",
    };
    const signal = computeSignal({
      pair,
      direction: "buy",
      reference: fresh("100"),
      current: stale,
      config,
      now,
    });
    expect(signal.state).toBe("stale");
    expect(signal.terminal).toBe("hold");
  });

  it("accepts an observation exactly at the freshness boundary and rejects one second beyond", () => {
    const atLimit = {
      price: "101",
      observed_at: "2026-12-06T11:59:00.000Z",
      source: "saucerswap_rest",
    };
    expect(
      computeSignal({
        pair,
        direction: "buy",
        reference: fresh("100"),
        current: atLimit,
        config,
        now,
      }).state,
    ).toBe("crossed");
    const beyond = { ...atLimit, observed_at: "2026-12-06T11:58:59.999Z" };
    expect(
      computeSignal({
        pair,
        direction: "buy",
        reference: fresh("100"),
        current: beyond,
        config,
        now,
      }).state,
    ).toBe("stale");
  });

  it("rejects non-allowlisted pairs and directions with named reasons", () => {
    const badPair = computeSignal({
      pair: { token_in: "0.0.1", token_out: "0.0.2" },
      direction: "buy",
      reference: fresh("100"),
      current: fresh("101"),
      config,
      now,
    });
    expect(badPair.state).toBe("pair_mismatch");
    expect(badPair.reason).toBe("SIGNAL_PAIR_NOT_ALLOWLISTED");
    const badDirection = computeSignal({
      pair,
      direction: "short",
      reference: fresh("100"),
      current: fresh("101"),
      config,
      now,
    });
    expect(badDirection.state).toBe("direction_mismatch");
  });

  it("flags source mismatches between reference and current observations", () => {
    const other = {
      price: "101",
      observed_at: "2026-12-06T11:59:50.000Z",
      source: "different_source",
    };
    const signal = computeSignal({
      pair,
      direction: "buy",
      reference: fresh("100"),
      current: other,
      config,
      now,
    });
    expect(signal.state).toBe("source_mismatch");
  });

  it("returns unavailable when the source is down", () => {
    const signal = computeSignal({
      pair,
      direction: "buy",
      reference: fresh("100"),
      current: null,
      config,
      now,
    });
    expect(signal.state).toBe("unavailable");
  });

  it("computes movement in basis points", () => {
    expect(priceMovementBps("100", "100.25")).toBe(25);
    expect(priceMovementBps("100", "99")).toBe(-100);
    expect(() => priceMovementBps("0", "1")).toThrowError(/positive finite/);
  });
});

describe("SaucerSwap adapters", () => {
  it("converts Hedera ids to EVM addresses and encodes V2 paths", () => {
    expect(hederaIdToEvmAddress("0.0.15058")).toBe(
      "0x0000000000000000000000000000000000003ad2",
    );
    const path = encodeV2Path(["0.0.15058", "0.0.1183558"], [3000]);
    expect(path).toMatch(/^0x/);
    expect(path.length).toBe(2 + 2 * (20 + 3 + 20));
  });

  it("encodes and decodes QuoterV2 calls", () => {
    const path = encodeV2Path(["0.0.15058", "0.0.1183558"], [3000]);
    const calldata = encodeQuoteCalldata(path, 1000000);
    expect(calldata.slice(0, 2)).toBe("0x");
    expect(calldata.length).toBeGreaterThan(10);
  });

  it("lists and finds pools through the REST adapter with injection", async () => {
    const pools = [
      {
        tokenA: { id: "0.0.15058" },
        tokenB: { id: "0.0.1183558" },
        fee: 3000,
        liquidity: "100",
      },
      {
        tokenA: { id: "0.0.1" },
        tokenB: { id: "0.0.2" },
        fee: 3000,
        liquidity: "5",
      },
    ];
    const client = createSaucerswapRestClient({
      fetchImpl: async () => ({ ok: true, json: async () => pools }),
    });
    const found = await client.findPool({
      tokenA: "0.0.1183558",
      tokenB: "0.0.15058",
      fee: 3000,
    });
    expect(found.liquidity).toBe("100");
    expect(
      await client.findPool({ tokenA: "0.0.9", tokenB: "0.0.8" }),
    ).toBeNull();
  });

  it("quotes through the JSON-RPC adapter with injection", async () => {
    const result = encodeFunctionResult({
      abi: QUOTER_ABI,
      functionName: "quoteExactInput",
      result: [123456n, [7n], [0], 50000n],
    });
    const client = createQuoterClient({
      fetchImpl: async () => ({
        json: async () => ({ jsonrpc: "2.0", id: 1, result }),
      }),
    });
    try {
      const quote = await client.quoteExactInput({
        path: encodeV2Path(["0.0.15058", "0.0.1183558"], [3000]),
        amountIn: 1000000,
      });
      expect(quote.amount_out).toBe("123456");
    } catch (error) {
      // encoding shape mismatch is a test-data issue, surface it
      throw error;
    }
  });

  it("propagates RPC errors as unavailable quote sources", async () => {
    const client = createQuoterClient({
      fetchImpl: async () => ({
        json: async () => ({
          error: { code: -32000, message: "execution reverted" },
        }),
      }),
    });
    await expect(
      client.quoteExactInput({ path: "0x1234", amountIn: 1 }),
    ).rejects.toThrowError(/execution reverted/);
  });
});
