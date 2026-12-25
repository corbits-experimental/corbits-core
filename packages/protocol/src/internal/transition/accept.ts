import { parse } from "../shapes/parse.ts";
import { parseNewInput, type NewInput } from "../events/schema.ts";
import { NODE_IDS } from "../shapes/ids.ts";
import type { Sigs } from "../shapes/proof.ts";
import { classifyKind } from "../events/kinds.ts";
import type { RunState } from "../projections/run-state.ts";
import { GateAnswer } from "../shapes/gate.ts";
import { refuse, type Failure } from "../shapes/misc.ts";
import { isTerminal } from "../projections/terminal.ts";
import { inputIdProblem, signalNameProblem } from "./transition.ts";

// An input a node may push, or why not, in words a person can act on.
export type Accepted =
  { ok: true; input: NewInput } | { ok: false; error: Failure };

const runOf = (state: RunState): string => state.status.runId ?? "(none)";

function ended(state: RunState): Accepted | undefined {
  if (!isTerminal(state)) return undefined;
  return refuse("run-ended", `run ${runOf(state)} has ended`);
}

// An answer is legal only while its gate is open (§3.3), and must fit the
// gate's type; checking here refuses it at the edge rather than leaving the
// executor to drop it.
function fits(
  state: RunState,
  gateId: string,
  answer: GateAnswer,
): Accepted | undefined {
  const gate = state.gates.find((open) => open.gateId === gateId);
  if (gate === undefined) {
    return refuse("not-found", `no open gate ${gateId} on run ${runOf(state)}`);
  }
  if (gate.type === "approval" && answer.decision === undefined) {
    const message = `gate ${gateId} is an approval gate: answer it with a decision, "approved" or "denied"`;
    return refuse("invalid-request", message);
  }
  if (gate.type === "answer" && answer.content === undefined) {
    const message = `gate ${gateId} is an answer gate: answer it with content, the result it waits for`;
    return refuse("invalid-request", message);
  }
  return undefined;
}

// What only a node pushes, through its inbox: a timer's firing, a child's end, a parent's cancel
// and a message another run sent, and any id
// in the nodes' partition. A caller's would fire a timer early, end a child
// for its parent, or take the id the node's own input needs.
function nodeOwned(input: NewInput): string | undefined {
  if (input.kind === "input.timer") return "an input.timer";
  if (input.kind === "input.childEnded") return "a child's end";
  if (input.kind === "input.cancel" && input.data.origin === "parent") {
    return "a parent's cancel";
  }
  if (
    input.kind === "input.message" &&
    input.data.message.fromRunId !== undefined
  ) {
    return "a message with a fromRunId";
  }
  const { inputId } = input.data;
  return inputId.startsWith(NODE_IDS) ? `input id ${inputId}` : undefined;
}

// A module input the run declares no module for, an input only a node
// pushes, an input id another kind of input owns, or a signal named like an
// input kind. Before its director is
// resolved a run declares nothing yet, so its input is queued: the executor
// refuses it then if the director does not carry its module.
function ownership(state: RunState, input: NewInput): Accepted | undefined {
  const of = classifyKind(input.kind);
  if (
    of.type === "module" &&
    state.status.directorHash !== undefined &&
    !state.status.modules?.some((ref) => ref.name === of.module)
  ) {
    const message = `run ${runOf(state)} declares no module ${of.module}`;
    return refuse("unknown-module", message);
  }
  const owned = nodeOwned(input);
  if (owned) return refuse("invalid-request", `${owned} is the node's to push`);
  const wrong =
    inputIdProblem(input.kind, input.data.inputId) ?? signalNameProblem(input);
  return wrong === undefined ? undefined : refuse("invalid-request", wrong);
}

// Whether a node may push `input` to the run whose state is given
//: `run-ended` once the run has its terminal event,
// `invalid-request` for a value that is not a `NewInput`, and for an answer
// what `answerInput` checks. Every node checks an input here before it
// pushes it, so each refuses alike.
export function acceptInput(state: RunState, input: unknown): Accepted {
  const over = ended(state);
  if (over) return over;
  const parsed = parseNewInput(input);
  if (!parsed.ok) {
    return refuse("invalid-request", `input: ${parsed.issues.join("; ")}`);
  }
  const { value } = parsed;
  const owned = ownership(state, value);
  if (owned) return owned;
  if (value.kind === "input.answer") {
    const misfit = fits(state, value.data.gateId, value.data.answer);
    if (misfit) return misfit;
  }
  return { ok: true, input: value };
}

// The `input.answer` for `answer` to gate `gateId` of the run (§3.3), or why
// it cannot be one: `not-found` when no such gate is open, `invalid-request`
// when `answer` is not a `GateAnswer` (the message names the field) or does
// not fit the gate's type, `run-ended` when the run has ended.
export function answerInput(
  state: RunState,
  given: { gateId: string; answer: unknown; inputId: string },
): Accepted {
  const { gateId, inputId } = given;
  const open = state.gates.some((gate) => gate.gateId === gateId);
  const parsed = parse(GateAnswer, given.answer);
  if (!isTerminal(state) && open && !parsed.ok) {
    return refuse("invalid-request", `answer: ${parsed.issues.join("; ")}`);
  }
  return acceptInput(state, {
    kind: "input.answer",
    data: { inputId, gateId, answer: parsed.ok ? parsed.value : {} },
  });
}

// The operator's `input.cancel` for `reason` (§3.6), or why it cannot be
// one: `invalid-request` for an empty reason, then `run-ended` once the run
// has ended. `principal` is who cancelled, as `GateAnswer.principal` is
// who answered, and `sigs` is what they signed.
export function cancelInput(
  state: RunState,
  given: {
    reason: string;
    principal?: string | undefined;
    sigs?: Sigs | undefined;
    inputId: string;
  },
): Accepted {
  const { reason, principal, sigs, inputId } = given;
  if (reason === "") {
    return refuse("invalid-request", "reason must be non-empty");
  }
  return acceptInput(state, {
    kind: "input.cancel",
    data: {
      inputId,
      reason,
      origin: "operator",
      ...(principal === undefined ? {} : { principal }),
      ...(sigs === undefined ? {} : { sigs }),
    },
  });
}
