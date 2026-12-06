export function independentBuyerGate(env = process.env) {
  const missing = [
    "INDEPENDENT_BUYER_ACCOUNT_ID",
    "INDEPENDENT_BUYER_PRIVATE_KEY",
    "INDEPENDENT_BUYER_QUALIFICATION_ATTESTATION",
  ].filter((key) => !env[key]);
  if (missing.length) {
    return {
      status: "NOT RUN",
      reason: `independent buyer prerequisite absent: ${missing.join(",")}`,
      live: false,
      transaction_submitted: false,
      consensus_observed: false,
      missing,
    };
  }
  return {
    status: "UNAVAILABLE",
    reason:
      "live independent-buyer settlement submission is not implemented in this fixture build",
    live: false,
    transaction_submitted: false,
    consensus_observed: false,
    missing: [],
  };
}
