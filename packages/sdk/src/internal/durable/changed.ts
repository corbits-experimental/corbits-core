import { jcs } from "@corbits-experimental/core-protocol";
import { undoneBy, type Asked, type Problem, type Undo } from "./format.ts";

// Thrown where the function no longer does what the log says it did.
export class Changed extends Error {
  constructor(readonly problem: Problem) {
    super(problem.why);
  }
}

// What of a step must stay as the log has it. The policy around it may
// change under a live run, and so may words for a model or a person, and
// the length of a wait. Each key is named, since a record may hold one that
// this version does not know (r[durable.shapes.open]).
function mustStay(asked: Asked): unknown {
  if ("call" in asked) {
    const { tool, with: input } = asked.call;
    return { call: tool, input };
  }
  if ("op" in asked) {
    const { module, op, with: input } = asked.op;
    return { module, op, input };
  }
  if ("child" in asked) {
    const { director, with: input } = asked.child;
    return { child: director, input };
  }
  if ("prompt" in asked) return { prompt: asked.prompt.about };
  if ("gate" in asked) return { gate: asked.gate.type };
  if ("signal" in asked) {
    const { name, of } = asked.signal;
    return { signal: name, of };
  }
  if ("message" in asked) return "message";
  if ("input" in asked) return { kind: asked.input.kind };
  if (undoneBy(asked) !== undefined) return { undo: undoneBy(asked) };
  if ("sleep" in asked || "until" in asked) return "sleep";
  return "now";
}

export const isSame = (held: Asked, now: Asked): boolean =>
  jcs(mustStay(held)) === jcs(mustStay(now));

export const isSameUndo = (held: Undo | undefined, now: Undo): boolean =>
  held !== undefined && held.outputAs === now.outputAs && isSame(held, now);
