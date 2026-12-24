import { childTrigger } from "../internal/shapes/child-link.ts";
import { expect, test } from "bun:test";
import { isDecisionEvent, parseEvent, type Event } from "../index.ts";
import { childEnded } from "../internal/node/child.ts";
import { isInputEvent } from "../internal/events/schema.ts";

const parent = "run-parent";

const child = "run-child";

function event(seq: number, kind: string, data: unknown, extra = {}): Event {
  const parsed = parseEvent({
    v: 1,
    runId: parent,
    seq,
    id: `e${String(seq)}`,
    at: "2026-11-24T10:00:00.000Z",
    actor: { executorId: "x", lease: 1 },
    kind,
    data,
    ...extra,
  });
  if (!parsed.ok) throw new TypeError(parsed.issues.join("; "));
  return parsed.value;
}

const startedRun = event(1, "run.started", {
  directorRef: "p",
  trigger: childTrigger(parent, "step-1", { ref: "in" }),
});

// What a child's trigger and end are is in duties/node.jsonl and
// names/node-inputs.jsonl, and what applyDecision folds in
// reads/apply-decision.jsonl; the class guards are TypeScript's own.
test("`isDecisionEvent` and `isInputEvent` tell a decision and an input apart [director.apply-decision]", () => {
  const ended = childEnded(child, { status: "completed" });
  expect(isInputEvent(event(2, ended.kind, ended.data))).toBe(true);
  expect(isInputEvent(startedRun)).toBe(false);
  expect(isDecisionEvent(startedRun)).toBe(true);
});
