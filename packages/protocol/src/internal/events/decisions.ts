import { type } from "arktype";
import { GateId, Name, RunId, StepId, TimerId } from "../ids.ts";
import { Turn } from "../shapes/content.ts";
import {
  InferenceSourceRef,
  TokenUsage,
  ToolCall,
} from "../shapes/inference.ts";
import { GateType } from "../shapes/gate.ts";
import {
  PrincipalId,
  Failure,
  IsoTime,
  Labels,
  objectOnly,
  safeInteger,
} from "../shapes/misc.ts";
import { ValueRef } from "../shapes/value-ref.ts";
import { Sigs } from "../integrity/proof.ts";
import type { Envelope } from "./envelope.ts";
import { ModuleRef } from "../modules/names.ts";

const ref = type({ "+": "reject", ref: "string" });

// What started a run: who or what asked (`type`) and what it handed over.
export const Trigger = type({
  "+": "reject",
  type: "string > 0",
  payload: "unknown",
});
export type Trigger = typeof Trigger.infer;

export const DECISIONS = {
  // Appended by the node that starts the run, alone. `principal` is who
  // asked, as the node authenticated them, and `labels` what the run is for,
  // in the asker's words; a child's are its parent's.
  // `sigs` is what that principal signed, a claim for a reader to check; a
  // child never has it.
  // The kernel reads none of the three. `directorHash` is the version the
  // run is to start under, a request: what a director decides under is
  // recorded by `director.resolved`. `pool` is where it runs: only an
  // executor whose credential lists the pool takes it.
  // `scheduleToStartMs`: the node fails the run if no executor has appended
  // to it that long after this event's `at`.
  "run.started": type({
    "+": "reject",
    directorRef: Name,
    trigger: Trigger,
    "directorHash?": "string > 0",
    "pool?": Name,
    "scheduleToStartMs?": safeInteger(1),
    "principal?": PrincipalId,
    "sigs?": Sigs,
    "labels?": Labels,
  }),
  // Appended by the executor, never a director: first in the batch that
  // decides on `started`, and again before the first decision made under a
  // director whose hash differs from the one recorded.
  // `modules` names each module the director carries; a module kind is
  // legal only while the latest `director.resolved` declares its module
  //. Absent for a director that carries none.
  "director.resolved": type({
    "+": "reject",
    directorRef: Name,
    directorHash: "string",
    "modules?": ModuleRef.array(),
  }),
  "run.completed": objectOnly(type({ "+": "reject", "output?": ref })),
  "run.failed": type({ "+": "reject", error: Failure }),
  "run.cancelled": objectOnly(type({ "+": "reject" })),
  // `by`: the step that settled first in a race and so stopped this one
  //; without it, an `input.cancel` stopped it.
  "cancel.propagated": type({ "+": "reject", stepId: StepId, "by?": StepId }),
  "step.started": type({
    "+": "reject",
    stepId: StepId,
    attempt: safeInteger(1),
    input: ref,
  }),
  // `inputId`: the input the step took, whose data is its output, for a
  // step that waited for one; no other step may take it.
  "step.completed": type({
    "+": "reject",
    stepId: StepId,
    attempt: safeInteger(1),
    output: ref,
    "inputId?": "string",
  }),
  "step.failed": type({
    "+": "reject",
    stepId: StepId,
    attempt: safeInteger(1),
    error: Failure,
    retriesExhausted: "boolean",
    "routedTo?": StepId,
  }),
  // A step that will not run in this run: its director decided so (its
  // `when` read false), or, with `by`, a settled step left it nothing to run
  // on.
  "step.skipped": type({ "+": "reject", stepId: StepId, "by?": StepId }),
  "step.attemptScheduled": type({
    "+": "reject",
    stepId: StepId,
    nextAttempt: safeInteger(1),
    timerId: TimerId,
    fireAt: IsoTime,
  }),
  "signal.awaited": type({
    "+": "reject",
    "stepId?": StepId,
    signalName: "string",
    "correlationId?": "string",
  }),
  "signal.abandoned": type({
    "+": "reject",
    "stepId?": StepId,
    signalName: "string",
    "correlationId?": "string",
  }),
  // `request` is what the person answering sees, shaped by whatever opened
  // the gate (a pending tool's `request`, what access asked to have
  // approved), and `reason` why it asks; the protocol reads neither.
  // `expiresAt` describes the deadline a director keeps with a `timer.set`:
  // the timer is what acts.
  "gate.opened": type({
    "+": "reject",
    gateId: GateId,
    type: GateType,
    "stepId?": StepId,
    "call?": ToolCall,
    "request?": "unknown",
    "reason?": "string",
    "expiresAt?": IsoTime,
  }),
  // A deadline is a `timer.set` the director decides on when it fires, so a
  // gate only ever clears because it was resolved, and says no more.
  "gate.cleared": type({ "+": "reject", gateId: GateId }),
  // `directorHash`: the version of the child's director the parent's
  // carries, which the node starts the child under; `pool`, the pool it
  // starts in, never the parent's by default; `scheduleToStartMs`, the bound
  // its `run.started` carries.
  "child.spawned": type({
    "+": "reject",
    "stepId?": StepId,
    childRunId: RunId,
    directorRef: Name,
    "directorHash?": "string > 0",
    "pool?": Name,
    "scheduleToStartMs?": safeInteger(1),
    input: ref,
  }),
  "child.cancelRequested": type({ "+": "reject", childRunId: RunId }),
  "turn.appended": type({ "+": "reject", turn: Turn }),
  "turn.compacted": type({
    "+": "reject",
    fromSeq: safeInteger(1),
    toSeq: safeInteger(1),
    summary: Turn.array(),
    compactor: "string",
    reason: "string",
  }),
  "usage.recorded": type({
    "+": "reject",
    usage: TokenUsage,
    source: InferenceSourceRef,
  }),
  checkpoint: type({ "+": "reject", message: "string" }),
  // A timer lives in the log: a node reads it from the `timers` projection
  // and fires it by pushing input.timer.
  "timer.set": type({ "+": "reject", timerId: TimerId, at: IsoTime }),
  "timer.cleared": type({ "+": "reject", timerId: TimerId }),
  // The record of an erasure, appended by the node, never an executor, and
  // before any content goes: `values` names the values
  // erased, by position or, for bytes, by blob, and without it every value
  // at or before this event is.
  // `principal` is who ordered it, as the node authenticated them.
  "values.erased": type({
    "+": "reject",
    "values?": ValueRef.array().atLeastLength(1),
    "principal?": PrincipalId,
  }),
} as const;

// The decisions the node appends, which name no cause: a run's start and
// the record of an erasure.
export const UNCAUSED: ReadonlySet<string> = new Set([
  "run.started",
  "values.erased",
]);

export type DecisionKind = keyof typeof DECISIONS;
export type DecisionData<K extends DecisionKind = DecisionKind> =
  (typeof DECISIONS)[K]["infer"];

export type DecisionEvent<K extends DecisionKind = DecisionKind> = {
  [Q in K]: Envelope & { kind: Q; data: DecisionData<Q> };
}[K];
