import type { BlobEntry } from "../ports/blobs.ts";
import { type, type Type } from "arktype";
import type { Envelope } from "./envelope.ts";
import type { PortResult } from "./intents.ts";
import { INPUT_ID } from "./input-id.ts";

import { type EventId, IntentId } from "../shapes/ids.ts";
import { Sigs } from "../shapes/proof.ts";
import { excluding, PrincipalId, Failure } from "../shapes/misc.ts";
import type { EventClass } from "./kinds.ts";
import { MODULE_KINDS } from "../shapes/module-names.ts";
export { isModuleKind, ModuleRef } from "../shapes/module-names.ts";
export { classifyKind } from "./kinds.ts";

// The closed wrappers the kernel knows around a module's payload
//. Each has one slot it never reads: `data`, `input` or
// `output`. Only the module that owns the kind gives that slot a shape.

export type ModuleDecisionKind = `${string}:${string}`;
export type ModuleIntentKind = `intent.${string}:${string}`;
export type ModuleOutcomeKind = `outcome.${string}:${string}`;
export type ModuleInputKind = `input.${string}:${string}`;

export type ModuleDecisionEvent = Envelope & {
  kind: ModuleDecisionKind;
  data: { data: unknown };
};

// `key`, when the director gives one, is the call's idempotency identity
// beside its intent id, kept across a step's retries; the adapter reads it
// from `PortContext.key`.
export type ModuleIntentEvent = Envelope & {
  kind: ModuleIntentKind;
  data: { intentId: IntentId; key?: string; input: unknown };
};

export type ModuleOutcomeEvent = Envelope & {
  kind: ModuleOutcomeKind;
  causationId: EventId;
  data: { intentId: IntentId; result: PortResult<unknown> };
};

// `inputId` is `<module>:<id>`: a module's input ids are its own, so none
// collides with an id a kernel input owns (a timer's, a child's signal).
export type ModuleInputEvent = Envelope & {
  kind: ModuleInputKind;
  data: { inputId: string; principal?: string; sigs?: Sigs; data: unknown };
};

export type ModuleEvent =
  | ModuleDecisionEvent
  | ModuleIntentEvent
  | ModuleOutcomeEvent
  | ModuleInputEvent;

// What the inbox carries for a module.
export type ModuleNewInput = {
  kind: ModuleInputKind;
  data: { inputId: string; principal?: string; sigs?: Sigs; data: unknown };
  blobs?: BlobEntry[];
};

const result = type.or(
  { "+": "reject", ok: "true", output: "unknown" },
  { "+": "reject", ok: "false", error: Failure },
);

// A class's kinds, as the kind's own check and its published schema say.
function kindOf(cls: EventClass): Type {
  const { pattern, reserved } = MODULE_KINDS[cls];
  return excluding(
    pattern,
    reserved,
    `a ${cls} kind of a module that is not intent, outcome or input`,
  ) as Type;
}

export interface ModuleWrapper {
  readonly kind: Type;
  readonly data: Type;
}

// Each class's kind pattern and wrapper: an event of a module kind is
// checked as far as the kernel knows it, envelope and wrapper, never the
// module's slot. Each wrapper is closed but for its one slot.
export const MODULE_WRAPPERS: Readonly<Record<EventClass, ModuleWrapper>> = {
  decision: {
    kind: kindOf("decision"),
    data: type({ "+": "reject", data: "unknown" }) as Type,
  },
  intent: {
    kind: kindOf("intent"),
    data: type({
      "+": "reject",
      intentId: IntentId,
      "key?": "string > 0",
      input: "unknown",
    }) as Type,
  },
  outcome: {
    kind: kindOf("outcome"),
    data: type({ "+": "reject", intentId: IntentId, result }) as Type,
  },
  input: {
    kind: kindOf("input"),
    data: type({
      "+": "reject",
      inputId: INPUT_ID,
      "principal?": PrincipalId,
      "sigs?": Sigs,
      data: "unknown",
    }) as Type,
  },
};
