import type { Failure } from "../shapes/misc.ts";
import { TRANSITION_RULES, type RuleId } from "./transition-rules.ts";

// A refusal names the rule broken and that rule's code.
export type TransitionResult =
  { ok: true } | { ok: false; error: Failure & { code: string; rule: string } };

// A check's answer: the rule an event breaks, by id, so the fixtures can
// name the branch that refused and not only its code.
export type Verdict =
  { ok: true } | { ok: false; rule: RuleId; message: string };

export const OK: Verdict = { ok: true };

export function reject(rule: RuleId, message: string): Verdict {
  return { ok: false, rule, message };
}

export function resultOf(verdict: Verdict): TransitionResult {
  if (verdict.ok) return verdict;
  const { code } = TRANSITION_RULES[verdict.rule];
  const { rule, message } = verdict;
  return { ok: false, error: { message, code, rule } };
}
