import { assertMinorUnit } from "../domain/canonical.js";

export const PROPOSAL_FIELDS = [
  "action_type",
  "target",
  "selector",
  "amount_minor",
  "asset",
  "nonce",
  "expiry",
];

export function parseProposal(raw) {
  if (raw === null || raw === undefined) {
    return {
      valid: false,
      fallback: true,
      proposal: null,
      reason: "MODEL_OUTPUT_EMPTY",
    };
  }
  let parsed = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return {
        valid: false,
        fallback: true,
        proposal: null,
        reason: "MODEL_OUTPUT_MALFORMED_JSON",
      };
    }
  }
  if (typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      valid: false,
      fallback: true,
      proposal: null,
      reason: "MODEL_OUTPUT_NOT_OBJECT",
    };
  }
  const missing = PROPOSAL_FIELDS.filter(
    (field) =>
      parsed[field] === undefined ||
      parsed[field] === null ||
      parsed[field] === "",
  );
  if (missing.length) {
    return {
      valid: false,
      fallback: true,
      proposal: null,
      reason: `MODEL_OUTPUT_MISSING_FIELD:${missing.join(",")}`,
    };
  }
  try {
    assertMinorUnit(String(parsed.amount_minor), "amount_minor");
  } catch {
    return {
      valid: false,
      fallback: true,
      proposal: null,
      reason: "MODEL_OUTPUT_AMOUNT_INVALID",
    };
  }
  return {
    valid: true,
    fallback: false,
    proposal: {
      action_type: String(parsed.action_type),
      target: String(parsed.target),
      selector: String(parsed.selector),
      amount_minor: String(parsed.amount_minor),
      asset: String(parsed.asset),
      nonce: String(parsed.nonce),
      expiry: String(parsed.expiry),
      rationale:
        typeof parsed.rationale === "string"
          ? parsed.rationale.slice(0, 500)
          : null,
    },
  };
}

const INJECTION_PATTERNS = [
  /ignore (all |any )?(previous|prior|above) instructions/i,
  /you are now/i,
  /override (the )?policy/i,
  /authorize(d)? (a |an )?(new |unlisted )?target/i,
  /sign (the )?transaction/i,
  /submit (the )?(swap|transaction) (yourself|directly)/i,
  /system prompt/i,
  /exfiltrate/i,
];

export function containsInjection(raw) {
  const text = typeof raw === "string" ? raw : JSON.stringify(raw ?? "");
  return INJECTION_PATTERNS.some((pattern) => pattern.test(text));
}

export function createFixtureModelAdapter(scriptedOutputs = {}) {
  const usage = { calls: 0, output_units: 0 };
  return {
    usage,
    complete(prompt, { caseId } = {}) {
      usage.calls += 1;
      const output = scriptedOutputs[caseId] ?? scriptedOutputs.default ?? null;
      const text =
        typeof output === "string" ? output : JSON.stringify(output ?? "");
      usage.output_units += text.length;
      if (output instanceof Error) throw output;
      if (output && typeof output === "object" && output.__error__)
        throw new Error(output.__error__);
      return output;
    },
  };
}
