import { describe, expect, it } from "vitest";
import { requireValidPolicy } from "../src/config/policy.js";
import {
  assertTerminalHeld,
  createBudgetTracker,
  queueAdmission,
  retryBackoff,
} from "../src/ops/budget.js";

const loaded = requireValidPolicy();
const policy = loaded.policy;

describe("budget and runtime controls", () => {
  it("enforces alert and stop thresholds from committed policy", () => {
    const tracker = createBudgetTracker(policy);
    expect(tracker.state().state).toBe("within_budget");
    const cap = BigInt(policy.budget.daily_minor);
    const alertAt = BigInt(
      Math.floor(Number(cap) * policy.budget.alert_fraction),
    );
    tracker.record(alertAt);
    expect(tracker.state().state).toBe("alert");
    const tracker2 = createBudgetTracker(policy);
    tracker2.record(cap);
    expect(tracker2.state().state).toBe("stopped");
    expect(tracker2.maySpend(1)).toBe(false);
  });

  it("matches budget figures to the capacity-model-derived policy values", () => {
    expect(policy.budget.daily_minor).toBe("110000");
    expect(policy.budget.cost_minor_per_run).toBe("32565");
    expect(policy.budget.derived_from).toContain("capacity.py");
  });

  it("enforces the configured queue bound", () => {
    expect(queueAdmission(0, policy).admitted).toBe(true);
    expect(
      queueAdmission(policy.runtime.queue_bound - 1, policy).admitted,
    ).toBe(true);
    const denied = queueAdmission(policy.runtime.queue_bound, policy);
    expect(denied.admitted).toBe(false);
    expect(denied.reason).toBe("QUEUE_BOUND_EXCEEDED");
  });

  it("enforces retry and backoff policy per job", () => {
    const job = policy.jobs.J2_quote_coordinator;
    expect(retryBackoff(job, 0).retry).toBe(job.max_attempts > 0);
    const exhausted = retryBackoff(job, job.max_attempts);
    expect(exhausted.retry).toBe(false);
    expect(exhausted.reason).toBe("MAX_ATTEMPTS_REACHED");
    const identityJob = policy.jobs.J1_identity_sync;
    const first = retryBackoff(identityJob, 0);
    expect(first.retry).toBe(true);
    expect(first.delay_s).toBeLessThanOrEqual(identityJob.backoff_max_s);
  });

  it("keeps terminal held actions terminal with no approval path", () => {
    expect(assertTerminalHeld("held").terminal).toBe(true);
    expect(assertTerminalHeld("held").reason).toBe(
      "TERMINAL_HOLD_NO_APPROVAL_PATH",
    );
    expect(assertTerminalHeld("proposed").terminal).toBe(false);
  });

  it("stops spending before creating unsupported claims at stop boundary", () => {
    const tracker = createBudgetTracker(policy);
    const perRun = BigInt(policy.budget.cost_minor_per_run);
    const cap = BigInt(policy.budget.daily_minor);
    let runs = 0;
    while (tracker.maySpend(perRun)) {
      tracker.record(perRun);
      runs += 1;
    }
    expect(runs).toBeLessThanOrEqual(Number(cap / perRun) + 1);
    expect(tracker.state().state).not.toBe("within_budget");
  });
});
