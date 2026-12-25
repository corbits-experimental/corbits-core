import {
  isModuleKind,
  parentOf,
  type Cause,
  type Command,
  type IntentEvent,
  type RunState,
} from "@corbits-experimental/core-protocol";
import { Draft } from "../decision/draft.ts";
import { isModuleOutcome, type Outcome } from "../decision/outcome.ts";
import { parkedGates } from "../decision/parked.ts";
import { endConversation, opening } from "./conversation.ts";
import { infer, onInference, onList, onTimer } from "./inference.ts";
import { shown } from "./show.ts";
import { prepare } from "./sidecar.ts";
import type { Agent } from "./spec.ts";
import {
  dispatchCalls,
  onAccess,
  onAnswer,
  onExpired,
  onOp,
  onTool,
} from "./tools.ts";

function started(agent: Agent, d: Draft, state: RunState): void {
  const turns = opening(state, d.at);
  if (typeof turns === "string") {
    const what = parentOf(state) ? "input" : "trigger payload";
    d.fail({ message: `${what}: ${turns}`, code: "invalid-trigger" });
    return;
  }
  for (const turn of turns) d.turn(turn);
  infer(agent, d);
}

function onInput(
  agent: Agent,
  d: Draft,
  cause: Cause & { type: "input" },
): void {
  const { event } = cause;
  if (isModuleKind(event.kind)) return shown(agent, d, cause);
  switch (event.kind) {
    case "input.message":
    case "input.signal":
    case "input.childEnded":
      shown(agent, d, cause);
      break;
    case "input.answer":
      onAnswer(agent, d, event);
      break;
    case "input.timer":
      onTimer(agent, d, event.data.timerId);
      onExpired(agent, d, event.data.timerId);
      break;
  }
}

function onOutcome(agent: Agent, d: Draft, cause: Outcome): void {
  if (isModuleOutcome(cause)) return onOp(agent, d, cause.event, cause.intent);
  const { event, intent } = cause;
  switch (event.kind) {
    case "outcome.inference.complete":
      if (intent.kind === "intent.inference.complete") {
        onInference(agent, d, event, intent);
      }
      break;
    case "outcome.tools.list":
      onList(agent, d, event);
      break;
    case "outcome.access.decide":
      onAccess(agent, d, event, accessCallId(intent));
      break;
    case "outcome.tools.run":
    case "outcome.isolation.call":
      if (
        intent.kind === "intent.tools.run" ||
        intent.kind === "intent.isolation.call"
      ) {
        onTool(agent, d, event, intent.data.input);
      }
      break;
    case "outcome.isolation.start":
    case "outcome.isolation.deliver":
    case "outcome.secrets.resolve":
    case "outcome.secrets.seal":
      prepare(agent, d, event, intent);
      break;
  }
}

function accessCallId(intent: IntentEvent): unknown {
  return intent.kind === "intent.access.decide"
    ? intent.data.input.context?.["callId"]
    : undefined;
}

export function decideAgent(
  agent: Agent,
  state: RunState,
  cause: Cause,
): Command[] {
  // The executor ends a cancelled run itself and stops its sidecars, and
  // the node cancels the children it started.
  if (cause.type === "input" && cause.event.kind === "input.cancel") return [];
  const d = new Draft(state, cause);
  // Another director left the run parked: an answer there means nothing to an
  // agent, nobody else clears the gate, and with it open the agent would wait.
  for (const { gateId } of parkedGates(state)) d.clear(gateId);
  if (cause.type === "started") started(agent, d, state);
  else if (cause.type === "outcome") onOutcome(agent, d, cause);
  else onInput(agent, d, cause);
  dispatchCalls(agent, d);
  endConversation(agent, d);
  return d.done();
}
