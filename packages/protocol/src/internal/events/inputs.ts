import { type } from "arktype";
import type { BlobEntry } from "../ports/blobs.ts";
import { GateId, RunId, SignalId, TimerId } from "../ids.ts";
import { Sigs } from "../integrity/proof.ts";
import { GateAnswer } from "../shapes/gate.ts";
import { SourceUsage } from "../shapes/inference.ts";
import { InboundMessage } from "../shapes/messages.ts";
import { Failure, PrincipalId } from "../shapes/misc.ts";
import type { Envelope } from "./envelope.ts";

// How a child ended, as its node reports it to its parent in
// `input.childEnded`: the `output` of a completed child, the `error` of a
// failed one, and what it and its own ended children spent (`treeUsage`).
export const ChildEnd = type({
  "+": "reject",
  status: "'completed' | 'failed' | 'cancelled'",
  "output?": { "+": "reject", ref: "string" },
  "error?": Failure,
  "usage?": SourceUsage.array(),
});
export type ChildEnd = typeof ChildEnd.infer;
export type ChildStatus = ChildEnd["status"];

// `inputId` is minted by whoever pushed the input and is the executor's dedup
// key, so a redelivered input is appended once. It is never empty, which
// would be one key every source could collide on.
export const INPUT_ID = "string > 0";
// `principal` is who sent a message or a signal, or who cancelled, as
// `GateAnswer.principal` is who answered: the node sets it from the caller
// it authenticated. `sigs` beside it, as an answer's, is what that principal
// signed.
export const INPUTS = {
  "input.message": type({
    "+": "reject",
    inputId: INPUT_ID,
    message: InboundMessage,
    "principal?": PrincipalId,
    "sigs?": Sigs,
  }),
  "input.signal": type({
    "+": "reject",
    inputId: INPUT_ID,
    signalName: "string",
    signalId: SignalId,
    payload: "unknown",
    "correlationId?": "string",
    "principal?": PrincipalId,
    "sigs?": Sigs,
  }),
  "input.cancel": type({
    "+": "reject",
    inputId: INPUT_ID,
    reason: "string",
    origin: "'self' | 'operator' | 'parent' | 'admin'",
    "principal?": PrincipalId,
    "sigs?": Sigs,
  }),
  "input.timer": type({ "+": "reject", inputId: INPUT_ID, timerId: TimerId }),
  // A child's end, pushed by its node to its parent: the
  // fold records it in the parent's `children` view, and the parent's
  // director decides on it as on any input.
  "input.childEnded": type({
    "+": "reject",
    inputId: INPUT_ID,
    childRunId: RunId,
    end: ChildEnd,
  }),
  "input.answer": type({
    "+": "reject",
    inputId: INPUT_ID,
    gateId: GateId,
    answer: GateAnswer,
  }),
  // The record of an input the executor would not append, so a refusal is never silent. Only the executor writes one: it is
  // never pushed, decided on, nor counted among the run's input ids, so a
  // refused input cannot spend an id another input owns.
  "input.refused": type({
    "+": "reject",
    inputId: INPUT_ID,
    kind: "string",
    code: "string",
    "rule?": "string",
    message: "string",
  }),
} as const;

export type InputKind = keyof typeof INPUTS;
export type InputData<K extends InputKind = InputKind> =
  (typeof INPUTS)[K]["infer"];

export type InputEvent<K extends InputKind = InputKind> = {
  [Q in K]: Envelope & { kind: Q; data: InputData<Q> };
}[K];

// The kernel inputs a node may push: every one but the executor's record.
export type PushedKind = Exclude<InputKind, "input.refused">;

// What the inbox carries of the kernel's inputs: an input before the
// executor gives it an envelope. `blobs` names the values of `data` its node
// put in the run's blobs, which the executor carries into
// the input's event.
export type NewInput<K extends PushedKind = PushedKind> = {
  [Q in K]: { kind: Q; data: InputData<Q>; blobs?: BlobEntry[] };
}[K];
