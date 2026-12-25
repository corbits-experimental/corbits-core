import {
  absentValues,
  moduleFold,
  moduleRefusal,
  type Event,
  type RunState,
} from "@corbits-experimental/core-protocol";
import { isOpen } from "../decision/views.ts";
import { ofChild, ofOutcome } from "./answers.ts";
import { errorOf, isWhole, problemOf } from "./noted.ts";
import { durable, parkedAt, type Problem } from "./format.ts";
import {
  callId,
  doubted,
  inOrder,
  owed,
  recordOf,
  unanswered,
} from "./records.ts";

// What a reader says of a run from its log, with none of its code.

export interface Reading {
  readonly phase: "running" | "parked" | "undoing" | "ended";
  readonly problem?: Problem;
  readonly error?: unknown;
  readonly waiting: readonly string[];
  readonly owed: readonly string[];
  readonly unanswered: readonly string[];
  readonly unread: readonly string[];
  readonly doubted: readonly string[];
}

type Refused = {
  readonly refused: { readonly code: "no-durable-module" | "module-version" };
};

export function reading(
  state: RunState,
  log: readonly Event[],
): Reading | Refused | { readonly unread: true } {
  const isDeclared = state.status.modules?.some((m) => m.name === durable.name);
  if (!isDeclared) return { refused: { code: "no-durable-module" } };
  // Of an earlier version too: the module's state then holds nothing.
  const reader = { ref: durable.name, modules: [durable] } as never;
  if (moduleRefusal(reader, {}, state)) {
    return { refused: { code: "module-version" } };
  }
  const own = log.filter((e) => e.kind.startsWith(`${durable.name}:`));
  // The module's input is none of its events: the step that took a stop holds
  // what it said, so one that was erased takes nothing from the answer.
  const told = log.filter((e) => e.kind !== durable.inputs.stop.kind);
  const d = durable.read(moduleFold([durable]).fold(told));
  if (absentValues(own).length > 0 || !isWhole(d)) return { unread: true };
  const error = errorOf(d.ended[0]);
  const isLive = state.status.status === "running";
  const isParked = isLive && !error && parkedAt(state, d);
  const problem = isParked ? problemOf(d.parked.at(-1)) : undefined;
  const known = inOrder(state, Object.keys(state.steps)).filter((id) =>
    recordOf(state.steps[id]!),
  );
  const isUnanswered = unanswered(state);
  const again = undoneTooEarly(log);
  return {
    phase: isLive
      ? error
        ? "undoing"
        : problem
          ? "parked"
          : "running"
      : "ended",
    ...(problem ? { problem } : {}),
    ...(error ? { error } : {}),
    waiting: known.filter((id) => isLive && isOpen(state.steps[id])),
    owed: owed(state, d).filter(
      (id) => state.steps[`undo-${id}`]?.phase !== "completed" || again.has(id),
    ),
    unanswered: known.filter(
      (id) => !isOpen(state.steps[id]) && isUnanswered(id),
    ),
    unread: unreadIn(state, log),
    doubted: [...doubted(d)],
  };
}

// The steps whose record cannot be read, in the order the log began them.
function unreadIn(state: RunState, log: readonly Event[]): string[] {
  const started = log.flatMap((e) =>
    e.kind === "step.started" ? [e.data.stepId as string] : [],
  );
  return [...new Set(started)].filter((id) => !recordOf(state.steps[id] ?? {}));
}

// The steps one of whose calls, or whose child, gave an output once their
// undo had begun: the undo cannot have taken that back.
function undoneTooEarly(log: readonly Event[]): Set<string> {
  // The step of each call and child, by its id.
  const steps = new Map<string, string>();
  const undone = new Set<string>();
  const late = new Set<string>();
  const heard = (id: string): void => {
    const step = steps.get(id);
    if (step !== undefined && undone.has(`undo-${step}`)) late.add(step);
  };
  for (const event of log) {
    const { kind } = event;
    const data = event.data as unknown as Record<string, never>;
    if (kind === "step.started") {
      const { stepId, attempt } = event.data as {
        stepId: string;
        attempt: number;
      };
      steps.set(callId(stepId, attempt), stepId);
      undone.add(stepId);
    } else if (kind === "child.spawned" && data["stepId"] !== undefined) {
      steps.set(data["childRunId"]!, data["stepId"]);
    } else if (kind === "input.childEnded") {
      if (ofChild(data["end"]!).ok) heard(data["childRunId"]!);
    } else if (
      kind.startsWith("outcome.") &&
      ofOutcome(kind, data["result"]!).ok
    ) {
      heard(data["intentId"]!);
    }
  }
  return late;
}
