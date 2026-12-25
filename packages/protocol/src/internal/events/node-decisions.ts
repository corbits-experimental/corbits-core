import { type } from "arktype";
import { Name, RunId, StepId } from "../shapes/ids.ts";
import { InboundMessage } from "../shapes/messages.ts";
import { excluding, PrincipalId, safeInteger } from "../shapes/misc.ts";
import { ValueRef } from "../shapes/value-ref.ts";
import { MODULE_KINDS } from "../shapes/module-names.ts";
import { INPUT_ID } from "./input-id.ts";

const { pattern, reserved } = MODULE_KINDS.input;
const INPUT_KIND = excluding(pattern, reserved, "a module input's kind");

// The decisions between a run and its node: the children and messages the
// node carries to other runs, and the erasure it records.
export const NODE_DECISIONS = {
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
    input: { "+": "reject", ref: "string" },
  }),
  // `input`: what the node pushes in place of a cancel to a child whose
  // director declares the module the kind names, `data` the module's own.
  "child.cancelRequested": type({
    "+": "reject",
    childRunId: RunId,
    "input?": {
      "+": "reject",
      kind: INPUT_KIND,
      data: "unknown",
    },
  }),
  // A run speaks to its parent, or to a live child of its own: the node
  // pushes `message` to it as an `input.message` whose `inputId` is
  // `messageId`. `to` is `parent` or the child's run id.
  "message.sent": type({
    "+": "reject",
    messageId: INPUT_ID,
    to: RunId,
    message: InboundMessage,
  }),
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
