export function createBudgetTracker(policy) {
  const budget = policy.budget;
  const dailyCap = BigInt(budget.daily_minor);
  const alertAt = BigInt(Math.floor(Number(dailyCap) * budget.alert_fraction));
  const stopAt = BigInt(Math.floor(Number(dailyCap) * budget.stop_fraction));
  let spent = 0n;
  const events = [];
  return {
    record(costMinor) {
      spent += BigInt(costMinor);
      events.push({
        cost_minor: String(costMinor),
        spent_minor: spent.toString(),
      });
      return this.state();
    },
    state() {
      if (spent >= stopAt)
        return {
          state: "stopped",
          spent_minor: spent.toString(),
          stop_at_minor: stopAt.toString(),
        };
      if (spent >= alertAt)
        return {
          state: "alert",
          spent_minor: spent.toString(),
          alert_at_minor: alertAt.toString(),
        };
      return { state: "within_budget", spent_minor: spent.toString() };
    },
    maySpend(costMinor) {
      return spent + BigInt(costMinor) <= stopAt;
    },
  };
}

export function queueAdmission(queueDepth, policy) {
  const bound = policy.runtime.queue_bound;
  if (queueDepth >= bound)
    return {
      admitted: false,
      reason: "QUEUE_BOUND_EXCEEDED",
      queue_bound: bound,
    };
  return { admitted: true, queue_bound: bound, depth: queueDepth };
}

export function retryBackoff(jobConfig, attempt) {
  if (attempt >= jobConfig.max_attempts) {
    return {
      retry: false,
      reason: "MAX_ATTEMPTS_REACHED",
      max_attempts: jobConfig.max_attempts,
    };
  }
  const base = Math.min(
    jobConfig.backoff_base_s * 2 ** attempt,
    jobConfig.backoff_max_s,
  );
  const jitter = base * jobConfig.jitter_fraction;
  return { retry: true, delay_s: base, jitter_window_s: jitter, attempt };
}

export function assertTerminalHeld(actionStatus) {
  if (actionStatus === "held") {
    return { terminal: true, reason: "TERMINAL_HOLD_NO_APPROVAL_PATH" };
  }
  return { terminal: false };
}
