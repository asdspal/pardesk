import Ajv from "ajv/dist/2020.js";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const ajv = new Ajv({ allErrors: true, strict: true });

export function loadJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function validatePolicy(
  policyPath = "2_system_design/config/policy.example.json",
) {
  const schema = loadJson("2_system_design/config/policy.schema.json");
  const policyText = readFileSync(policyPath, "utf8");
  const policy = JSON.parse(policyText);
  const validate = ajv.compile(schema);
  const valid = validate(policy);
  return {
    valid,
    errors: validate.errors ?? [],
    policy,
    sha256: createHash("sha256").update(policyText).digest("hex"),
  };
}

export function requireValidPolicy(policyPath) {
  const result = validatePolicy(policyPath);
  if (!result.valid) {
    throw new Error(`invalid policy: ${JSON.stringify(result.errors)}`);
  }
  return result;
}

export function admissionState(policy, activeRuns) {
  const concurrentCap = Math.max(
    1,
    Math.floor(policy.runtime.worker_slots / 4),
  );
  return activeRuns >= concurrentCap
    ? { state: "busy", active_runs: activeRuns, concurrent_cap: concurrentCap }
    : {
        state: "admit",
        active_runs: activeRuns,
        concurrent_cap: concurrentCap,
      };
}

export function refundWeightedPolls(policy) {
  const baseline = policy.invocations.baseline.J7_reconciliation_worker;
  const delta = policy.invocations.refund_delta.J7_reconciliation_worker;
  return baseline + policy.invocations.refund_probability * delta;
}
