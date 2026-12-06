import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  admissionState,
  refundWeightedPolls,
  requireValidPolicy,
} from "../src/config/policy.js";

function capacityRows() {
  const output = execFileSync(
    "python3",
    ["2_system_design/models/capacity.py"],
    {
      encoding: "utf8",
    },
  );
  const [header, ...lines] = output.trim().split("\n");
  const columns = header.split(",");
  return lines
    .filter((line) => line.includes(","))
    .map((line) =>
      Object.fromEntries(
        line.split(",").map((value, index) => [columns[index], value]),
      ),
    );
}

describe("capacity/policy configuration bridge", () => {
  it("validates committed policy and binds budget to generated capacity output", () => {
    const loaded = requireValidPolicy();
    expect(loaded.valid).toBe(true);
    expect(loaded.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(loaded.policy.runtime.body_bytes).toBe(65536);
    expect(loaded.policy.runtime.queue_bound).toBe(64);
    expect(loaded.policy.budget.expected_daily_minor).toBe("32565");
    expect(loaded.policy.budget.daily_minor).toBe("110000");

    const rows = capacityRows();
    const oneX = rows.find((row) => row.scenario === "1x");
    expect(oneX.daily_cost_usd).toBe("0.032565");
    expect(oneX.budget_cap_usd).toBe("0.11");
    expect(oneX.hedera_transactions_per_run).toBe("2.10");
    expect(oneX.hcs_messages_per_run).toBe("10.20");
    expect(Number(oneX.queued_slots)).toBeLessThanOrEqual(
      loaded.policy.runtime.queue_bound,
    );
    expect(refundWeightedPolls(loaded.policy)).toBeCloseTo(12.1, 6);
    expect(loaded.policy.jobs.J5_hcs_publisher.timeout_s).toBe(10);
    expect(loaded.policy.jobs.J5_hcs_publisher.max_attempts).toBe(4);
    expect(loaded.policy.budget.cost_minor_per_run).toBe("32565");
    expect(loaded.policy.budget.alert_fraction).toBe(0.8);
    expect(loaded.policy.budget.stop_fraction).toBe(1.0);
    expect(admissionState(loaded.policy, 0).state).toBe("admit");
    expect(admissionState(loaded.policy, 4).state).toBe("busy");
  });
});
