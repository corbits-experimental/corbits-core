import { type } from "arktype";
import { ResultContent } from "./content.ts";
import { Sigs } from "../integrity/proof.ts";
import { PrincipalId, objectOnly } from "./misc.ts";

// An `approval` gate asks a person to allow or deny a
// call; an `answer` gate waits for someone outside the run to supply the
// result of a call or step.
export const GateType = type("'approval' | 'answer'");
export type GateType = typeof GateType.infer;

// What answers a gate, carried by `input.answer`. `decision` answers an
// approval, `content` an answer gate (it becomes the call's or step's
// result), `reason` says why, and `principal` is who answered. The
// executor appends every input, so the envelope's actor is never the person:
// `principal` is the only record of them, set by the node from the caller it
// authenticated. `sigs` is what that principal signed, a claim for a reader
// to check; a director is never handed it.
export const GateAnswer = objectOnly(
  type({
    "+": "reject",
    "decision?": "'approved' | 'denied'",
    "content?": ResultContent,
    "reason?": "string",
    "principal?": PrincipalId,
    "sigs?": Sigs,
  }),
);
export type GateAnswer = typeof GateAnswer.infer;
