import type { Event } from "../events/schema.ts";
import { awaitsAnotherInput, classifyKind, classOf } from "../events/kinds.ts";
import type { RunState } from "../projections/run-state.ts";
import { NODE_IDS } from "../shapes/ids.ts";
import { isTerminal } from "../projections/terminal.ts";
import { timerInput } from "./timer.ts";
import {
  checkChildrenAndTurns,
  checkErased,
  checkSignalsAndGates,
  checkSteps,
  checkTimers,
  stopsLive,
} from "./transition-domain.ts";
import {
  OK,
  reject,
  resultOf,
  type TransitionResult,
  type Verdict,
} from "./transition-result.ts";
import { checkMessages } from "./transition-messages.ts";
import { checkUnserved, endsUnserved } from "./transition-unserved.ts";

// The legal-transition rules. The executor runs this before every append;
// the projections themselves stay lenient so any log can be read.

export type { TransitionResult } from "./transition-result.ts";

// Recorded, not decided; the node's `values.erased` takes no cause (§3.7).
const RECORDS = new Set<string>(["input.refused", "values.erased"]);

function checkEnvelope(state: RunState, event: Event): Verdict | null {
  if (event.seq !== state.head + 1) {
    return reject(
      "seq-follows-head",
      `seq ${String(event.seq)} does not follow head ${String(state.head)}`,
    );
  }
  if (state.head === 0) {
    return event.kind === "run.started"
      ? OK
      : reject("run-started-first", `${event.kind} before run.started`);
  }
  if (event.kind === "run.started") {
    return reject("run-started-once", "run.started after the run began");
  }
  if (event.runId !== state.status.runId) {
    return reject(
      "same-run",
      `event for run ${event.runId} in another run's log`,
    );
  }
  // The outcomes of calls still in flight are recorded after the terminal
  // event, and so are the inputs still queued, refused, and the node's
  // record of an erasure; nothing is decided on them. The executor stops
  // the run's live sidecars there too.
  const cls = classOf(event.kind);
  const record = cls === "outcome" || RECORDS.has(event.kind);
  if (isTerminal(state) && !record && !stopsLive(state, event)) {
    return reject(
      "ended-records-only",
      `${event.kind} after run ${state.status.status}`,
    );
  }
  return checkUnserved(state, event) ?? checkResolved(state, event);
}

// The executor resolves the director before deciding anything, so
// director.resolved is the event right after run.started. It comes again only
// to record that a different director decides from there on.
function checkResolved(state: RunState, event: Event): Verdict | null {
  if (
    state.head === 1 &&
    event.kind !== "director.resolved" &&
    !endsUnserved(event)
  ) {
    return reject("resolved-second", `${event.kind} before director.resolved`);
  }
  if (event.kind === "director.resolved") {
    if (event.data.directorRef !== state.status.directorRef) {
      return reject(
        "resolved-names-director",
        `director.resolved names ${event.data.directorRef}, not the run's director`,
      );
    }
    if (event.data.directorHash === state.status.directorHash) {
      return reject(
        "resolved-changes-hash",
        "director.resolved repeats the current hash",
      );
    }
  }
  // A decision names its cause, so the log can say why each one exists.
  const caused = event.causationId !== undefined || RECORDS.has(event.kind);
  if (classOf(event.kind) === "decision" && !caused) {
    return reject("decision-caused", `${event.kind} names no cause`);
  }
  return null;
}

// A module kind is legal only while the latest `director.resolved` declares
// its module, or it ends a call in flight, which nothing else could.
function checkModule(state: RunState, event: Event): Verdict {
  const of = classifyKind(event.kind);
  if (of.type === "unknown") {
    return reject("known-kind", `${event.kind} is no kind of the protocol`);
  }
  if (of.type === "kernel" || isAnswer(state, event)) return OK;
  return state.status.modules?.some((ref) => ref.name === of.module)
    ? OK
    : reject(
        "module-declared",
        `${event.kind}: the run's director declares no module ${of.module}`,
      );
}

const isAnswer = ({ inFlight }: RunState, { kind, data }: Event): boolean =>
  classOf(kind) === "outcome" &&
  inFlight.some((i) => i.data.intentId === (data as typeof i.data).intentId);

function checkPorts(state: RunState, event: Event): Verdict {
  const cls = classOf(event.kind);
  if (cls === "intent" && "intentId" in event.data) {
    const { intentId } = event.data;
    return state.intentIds.has(intentId)
      ? reject("intent-id-unused", `intent ${intentId} is already in the log`)
      : OK;
  }
  if (cls === "outcome" && "intentId" in event.data) {
    const { intentId } = event.data;
    const intent = state.inFlight.find((i) => i.data.intentId === intentId);
    if (!intent) {
      return reject("outcome-in-flight", `no intent ${intentId} in flight`);
    }
    if (
      intent.kind.slice("intent.".length) !==
      event.kind.slice("outcome.".length)
    ) {
      return reject("outcome-same-op", `${event.kind} answers ${intent.kind}`);
    }
    if (event.causationId !== intent.id) {
      return reject(
        "outcome-caused-by-intent",
        `outcome must be caused by event ${intent.id}`,
      );
    }
    return OK;
  }
  return cls === "input" ? checkInput(state, event) : OK;
}

const TIMER_IDS = `${NODE_IDS}timer-`;

// Input ids are partitioned: a module's are
// `<module>:<id>`, a kernel input's hold no colon, and `_timer-<id>` is the
// timers' alone, so no input can spend an id another input owns.
export function inputIdProblem(
  kind: string,
  inputId: string,
): string | undefined {
  const of = classifyKind(kind);
  if (of.type === "module") {
    const prefix = `${of.module}:`;
    return inputId.startsWith(prefix) && inputId.length > prefix.length
      ? undefined
      : `${kind} must have an input id that begins ${prefix}`;
  }
  if (inputId.includes(":")) {
    return `${kind} has input id ${inputId}: a colon belongs to a module's ids`;
  }
  if (kind !== "input.timer" && inputId.startsWith(TIMER_IDS)) {
    return `${kind} has input id ${inputId}, which belongs to a timer`;
  }
  return undefined;
}

// A signal named like a module's input kind would be taken, by a step
// awaiting that input, for the input itself.
export function signalNameProblem(input: {
  kind: string;
  data: object;
}): string | undefined {
  if (input.kind !== "input.signal") return undefined;
  const { signalName } = input.data as { signalName: string };
  if (!awaitsAnotherInput(signalName)) return undefined;
  return `input.signal named ${signalName}: that name awaits another input`;
}

function checkInput(state: RunState, event: Event): Verdict {
  // A refusal records an input the run did not take; it spends no id.
  if (
    event.kind === "input.refused" ||
    !("inputId" in event.data) ||
    event.data.inputId === undefined
  )
    return OK;
  const { inputId } = event.data;
  if (state.inputIds.has(inputId)) {
    return reject("input-id-unused", `input ${inputId} already appended`);
  }
  const wrong = inputIdProblem(event.kind, inputId);
  if (wrong !== undefined) return reject("input-id-partition", wrong);
  const named = signalNameProblem(event);
  if (named !== undefined) return reject("signal-name-free", named);
  if (event.kind === "input.timer") {
    const { timerId } = event.data;
    const owned = timerInput(timerId).data.inputId;
    if (inputId !== owned) {
      return reject(
        "timer-input-id",
        `input.timer must have input id ${owned}`,
      );
    }
    // A firing the run does not hold a timer for (never set, or cleared) is
    // the executor's to ack unrecorded, never to append.
    return state.timers.some((t) => t.timerId === timerId && !t.fired)
      ? OK
      : reject(
          "timer-held-unfired",
          `input.timer: timer ${timerId} is not set or has fired`,
        );
  }
  return OK;
}

// Cancellation wins: once asked for, the run may only end cancelled, and
// nothing new is started or asked of a port.
function requireRunning(state: RunState, event: Event): Verdict {
  if (state.status.cancelRequested) {
    return reject(
      "cancel-stops-new-work",
      `${event.kind} after cancellation was requested`,
    );
  }
  return OK;
}

function requireCancelRequested(state: RunState, event: Event): Verdict {
  return state.status.cancelRequested
    ? OK
    : reject(
        "cancel-requested",
        `${event.kind} without a cancellation request`,
      );
}

function checkRun(state: RunState, event: Event): Verdict {
  // After the end only the executor's stops are intents (checkEnvelope).
  if (classOf(event.kind) === "intent") {
    return isTerminal(state) ? OK : requireRunning(state, event);
  }
  switch (event.kind) {
    case "run.completed":
    case "run.failed":
    case "step.started":
    case "step.skipped":
    case "child.spawned":
      return requireRunning(state, event);
    case "cancel.propagated":
      // A racer stopped `by` the one that won goes while the run runs.
      if (event.data.by !== undefined) return requireRunning(state, event);
      return requireCancelRequested(state, event);
    case "run.cancelled":
      return requireCancelRequested(state, event);
    default:
      return OK;
  }
}

const CHECKS = [
  checkModule,
  checkErased,
  checkPorts,
  checkRun,
  checkSteps,
  checkTimers,
  checkSignalsAndGates,
  checkChildrenAndTurns,
  checkMessages,
];

// The rule `event` breaks after `state`, by id (transition-rules.ts), or
// OK: what `validateTransition` answers, and what the fixtures name.
export function judgeTransition(state: RunState, event: Event): Verdict {
  const envelope = checkEnvelope(state, event);
  if (envelope) return envelope;
  for (const check of CHECKS) {
    const result = check(state, event);
    if (!result.ok) return result;
  }
  return OK;
}

export function validateTransition(
  state: RunState,
  event: Event,
): TransitionResult {
  return resultOf(judgeTransition(state, event));
}
