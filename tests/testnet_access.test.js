import { describe, expect, it } from "vitest";
import { parseEnvFile, validateTestnetConfig } from "../src/config/testnet.js";

function completeEnv() {
  return {
    HEDERA_NETWORK: "hedera:testnet",
    SEPOLIA_CHAIN_ID: "11155111",
    HEDERA_MIRROR_BASE_URL: "https://testnet.mirrornode.hedera.com",
    SEPOLIA_RPC_URL: "https://sepolia.test.invalid",
    HEDERA_HCS_TOPIC_ID: "0.0.5001",
    ENS_ROOT_NAME: "pardesk.eth",
    QUOTE_SIGNER_ACCOUNT_ID: "0.0.1",
    QUOTE_SIGNER_PRIVATE_KEY: "PRIVATE_KEY_VALUE_1",
    POLICY_SIGNER_ACCOUNT_ID: "0.0.2",
    POLICY_SIGNER_PRIVATE_KEY: "PRIVATE_KEY_VALUE_2",
    HEDERA_PAYER_ACCOUNT_ID: "0.0.3",
    HEDERA_PAYER_PRIVATE_KEY: "PRIVATE_KEY_VALUE_3",
    HCS_PUBLISHER_ACCOUNT_ID: "0.0.4",
    HCS_PUBLISHER_PRIVATE_KEY: "PRIVATE_KEY_VALUE_4",
    SEPOLIA_BROADCASTER_ACCOUNT_ID:
      "0x0000000000000000000000000000000000000001",
    SEPOLIA_BROADCASTER_PRIVATE_KEY: "PRIVATE_KEY_VALUE_5",
  };
}

describe("testnet role and access gate", () => {
  it("rejects mainnet identifiers and wrong chain IDs", () => {
    const result = validateTestnetConfig({
      HEDERA_NETWORK: "mainnet",
      SEPOLIA_CHAIN_ID: "1",
    });
    expect(result.ok).toBe(false);
    expect(result.errors).toEqual(
      expect.arrayContaining([
        "HEDERA_NETWORK_MUST_BE_TESTNET",
        "SEPOLIA_CHAIN_ID_MUST_BE_11155111",
        "MAINNET_IDENTIFIER_FORBIDDEN",
      ]),
    );
  });

  it("requires role-separated accounts before live readiness", () => {
    const result = validateTestnetConfig({
      HEDERA_NETWORK: "testnet",
      SEPOLIA_CHAIN_ID: "11155111",
    });
    expect(result.ok).toBe(true);
    expect(result.live_ready).toBe(false);
    expect(result.warnings).toContain("QUOTE_SIGNER_ACCOUNT_ID_MISSING");
    expect(result.warnings).toContain("SEPOLIA_BROADCASTER_ACCOUNT_ID_MISSING");
  });

  it("accepts a complete role map without logging secret values", () => {
    const result = validateTestnetConfig(completeEnv());
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.live_ready).toBe(true);
    expect(JSON.stringify(result)).not.toContain("PRIVATE_KEY_VALUE");
  });

  it("rejects malformed and reused Hedera role accounts", () => {
    const env = completeEnv();
    env.POLICY_SIGNER_ACCOUNT_ID = env.QUOTE_SIGNER_ACCOUNT_ID;
    env.HCS_PUBLISHER_ACCOUNT_ID = "not-an-account";
    const result = validateTestnetConfig(env);
    expect(result.errors).toContain("HCS_PUBLISHER_ACCOUNT_ID_INVALID_FORMAT");
    expect(
      result.errors.some((error) =>
        error.startsWith("HEDERA_ROLE_ACCOUNT_REUSED"),
      ),
    ).toBe(true);
  });

  it("parses dotenv files without evaluating shell syntax", () => {
    expect(parseEnvFile('A=one\nB="two"\n# ignored\nBAD LINE\n')).toEqual({
      A: "one",
      B: "two",
    });
  });
});
