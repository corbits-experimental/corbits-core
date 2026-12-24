import type { Draft } from "../decision/draft.ts";
import { instantOf } from "../decision/times.ts";
import { evaluate, type Resolved, type SelectorContext } from "./selectors.ts";
import type { WaitStep } from "./steps.ts";

// When a wait step is due: `forMs` after it starts, or the time `until` reads.
export function waitUntil(
  d: Draft,
  wait: WaitStep,
  ctx: SelectorContext,
): Resolved {
  const due = wait.wait;
  if (due.until === undefined) {
    return { ok: true, value: new Date(d.now + due.forMs).toISOString() };
  }
  const until = evaluate(due.until, ctx);
  if (!until.ok) return until;
  const ms = instantOf(until.value);
  return ms === undefined
    ? {
        ok: false,
        message: `until needs a time, got ${JSON.stringify(until.value)}`,
      }
    : { ok: true, value: new Date(ms).toISOString() };
}
