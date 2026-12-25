import type { DecisionKind } from "../events/decisions.ts";
import type { InputKind } from "../events/inputs.ts";
import type { Event } from "../events/schema.ts";
import type { RunState } from "../projections/run-state.ts";
import { findAwait } from "../projections/signals.ts";
import { isPosition } from "../shapes/value-ref.ts";
import { timerInput } from "./timer.ts";
import { checkMessage } from "./transition-messages.ts";
import { OK, reject, type Verdict } from "./transition-result.ts";
import {
  checkRetry,
  checkSettle,
  checkSkip,
  checkStart,
  checkStopped,
} from "./transition-steps.ts";

type KernelKind = DecisionKind | InputKind;
type OfKind<K extends KernelKind> = Extract<Event, { kind: K }>;

type Check<K extends KernelKind> = (
  state: RunState,
  event: OfKind<K>,
) => Verdict;

const gateOpen = (state: RunState, gateId: string): boolean =>
  state.gates.some((gate) => gate.gateId === gateId);

function checkGateOpen(
  state: RunState,
  event: OfKind<"gate.cleared" | "input.answer">,
): Verdict {
  const { gateId } = event.data;
  return gateOpen(state, gateId)
    ? OK
    : reject("gate-open", `gate ${gateId} is not open`);
}

function checkSignalStep(
  state: RunState,
  event: OfKind<"signal.awaited" | "signal.abandoned">,
): Verdict {
  const { stepId } = event.data;
  return stepId !== undefined && !state.steps[stepId]
    ? reject("signal-step-known", `unknown step ${stepId}`)
    : OK;
}

function checkChildKnown(
  state: RunState,
  event: OfKind<"child.cancelRequested" | "input.childEnded">,
): Verdict {
  const { childRunId } = event.data;
  return state.children[childRunId]
    ? OK
    : reject("child-known", `unknown child ${childRunId}`);
}

// Cancellation wins: once asked for, the run may only end cancelled, and
// nothing new is started or asked of a port.
export function requireRunning(state: RunState, event: Event): Verdict {
  return state.status.cancelRequested
    ? reject(
        "cancel-stops-new-work",
        `${event.kind} after cancellation was requested`,
      )
    : OK;
}

function requireCancelRequested(state: RunState, event: Event): Verdict {
  return state.status.cancelRequested
    ? OK
    : reject(
        "cancel-requested",
        `${event.kind} without a cancellation request`,
      );
}

// An erasure names values already in the log; whether each is a value
// position of its event, or a blob an event lists as bytes, is the node's
// to judge, which reads those events.
function checkErased(state: RunState, event: OfKind<"values.erased">): Verdict {
  const positions = (event.data.values ?? []).filter((ref) => isPosition(ref));
  const ahead = positions.find((ref) => ref.seq > state.head);
  return ahead === undefined
    ? OK
    : reject(
        "erased-before",
        `values.erased names seq ${String(ahead.seq)}, past head ${String(state.head)}`,
      );
}

// The rules on one kind each, in the order they are checked: the first an
// event breaks is its refusal.
const BY_KIND: { readonly [K in KernelKind]?: readonly Check<K>[] } = {
  "run.completed": [requireRunning],
  "run.failed": [requireRunning],
  "run.cancelled": [requireCancelRequested],
  "step.started": [requireRunning, checkStart],
  "step.completed": [checkSettle],
  "step.failed": [checkSettle],
  "step.attemptScheduled": [checkRetry],
  "step.skipped": [requireRunning, checkSkip],
  "cancel.propagated": [
    // A racer stopped `by` the one that won goes while the run runs.
    (state, event) =>
      event.data.by === undefined
        ? requireCancelRequested(state, event)
        : requireRunning(state, event),
    checkStopped,
  ],
  "timer.set": [
    // A timer's input id is fixed by its id, so a fired id cannot fire
    // again and is spent.
    ({ inputIds }, { data: { timerId } }) =>
      inputIds.has(timerInput(timerId).data.inputId)
        ? reject("timer-set-unspent", `timer ${timerId} has already fired`)
        : OK,
  ],
  "timer.cleared": [
    ({ timers }, { data: { timerId } }) =>
      timers.some((timer) => timer.timerId === timerId)
        ? OK
        : reject("timer-clear-set", `timer ${timerId} is not set`),
  ],
  "signal.awaited": [checkSignalStep],
  "signal.abandoned": [
    checkSignalStep,
    // A delivery may have won the race, so no await is fine; an await on
    // the same step under another name or id is a mis-target.
    ({ signals }, { data }) =>
      findAwait(signals, data) === -1 &&
      data.stepId !== undefined &&
      signals.awaited.some((a) => a.stepId === data.stepId)
        ? reject(
            "abandon-matches-await",
            `signal.abandoned does not match step ${data.stepId}'s await`,
          )
        : OK,
  ],
  "gate.opened": [
    (state, { data: { gateId } }) =>
      gateOpen(state, gateId)
        ? reject("gate-opened-once", `gate ${gateId} is already open`)
        : OK,
  ],
  // An answer is taken only while its gate is open, so a late or early
  // one never reaches a director.
  "gate.cleared": [checkGateOpen],
  "input.answer": [checkGateOpen],
  "child.spawned": [
    requireRunning,
    ({ children }, { data: { childRunId } }) =>
      children[childRunId]
        ? reject("child-new", `child ${childRunId} already spawned`)
        : OK,
  ],
  "child.cancelRequested": [checkChildKnown],
  "input.childEnded": [
    checkChildKnown,
    ({ children }, { data: { childRunId } }) =>
      children[childRunId]?.status === undefined
        ? OK
        : reject("child-ends-once", `child ${childRunId} has ended`),
  ],
  "turn.compacted": [
    (_state, { seq, data: { fromSeq, toSeq } }) =>
      fromSeq <= toSeq && toSeq < seq
        ? OK
        : reject(
            "compaction-behind",
            `range [${String(fromSeq)}, ${String(toSeq)}] is not behind seq ${String(seq)}`,
          ),
  ],
  "message.sent": [checkMessage],
  "values.erased": [checkErased],
};

// The checks of `event`'s own kind: none for a module's, whose module alone
// knows its rules.
export function checksOf(
  event: Event,
): readonly ((state: RunState, event: Event) => Verdict)[] {
  const checks: readonly unknown[] = BY_KIND[event.kind as KernelKind] ?? [];
  return checks as readonly ((state: RunState, event: Event) => Verdict)[];
}
