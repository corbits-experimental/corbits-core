import {
  isModuleEvent,
  parse,
  type Cause,
  type Command,
  type Director,
  type RunState,
} from "@corbits-experimental/core-protocol";
import { isHeld } from "../children.ts";
import { Draft } from "../draft.ts";
import { definitionHash } from "../hash.ts";
import { isModuleOutcome } from "../modules.ts";
import { checkFlow, type Flow, type WorkflowSpec } from "./definition.ts";
import { carriedModules, onCall, onModuleInput } from "./modules.ts";
import { cancel, schedule } from "./schedule.ts";
import { onAnswer, onChildEnded, onOutcome, onTimer } from "./settle.ts";
import { runs, selectorContext } from "./views.ts";

// What a cause settles among the running steps.
function settle(d: Draft, flow: Flow, cause: Cause): void {
  if (cause.type === "started") return;
  if (cause.type === "outcome") {
    if (isModuleOutcome(cause)) {
      return onCall(d, flow, cause.event, cause.intent);
    }
    return onOutcome(d, flow, cause.event, cause.intent);
  }
  const { event } = cause;
  if (isModuleEvent(event)) return onModuleInput(d, flow, event);
  switch (event.kind) {
    case "input.childEnded":
      return onChildEnded(d, flow, event);
    case "input.answer":
      return onAnswer(d, flow, event);
    case "input.timer":
      return onTimer(d, flow, event.data.timerId);
  }
}

// A run whose input does not fit the workflow's `accepts` shape fails
// before any step starts, saying why.
function misfit(d: Draft, flow: Flow): boolean {
  if (d.cause.type !== "started" || flow.accepts === undefined) return false;
  const input = parse(flow.accepts, selectorContext(d.state).input);
  if (input.ok) return false;
  const why = input.issues.join("; ");
  d.fail({
    message: `workflow ${flow.id}: its input does not fit: ${why}`,
    code: "invalid-input",
  });
  return true;
}

function decideWorkflow(flow: Flow, state: RunState, cause: Cause): Command[] {
  const d = new Draft(state, cause);
  if (cause.type === "input" && cause.event.kind === "input.cancel") {
    cancel(d);
    return d.done();
  }
  if (misfit(d, flow)) return d.done();
  settle(d, flow, cause);
  schedule(d, flow);
  return d.done();
}

// The directors the workflow holds for its runs to start, each once. A
// child named by its address is not held: whoever serves it runs it.
function children(flow: Flow): Director[] {
  const directors = new Map<string, Director>();
  for (const step of runs(flow)) {
    const child =
      "run" in step ? step.run : "loop" in step ? step.loop : undefined;
    if (child && isHeld(child)) directors.set(child.ref, child);
  }
  return [...directors.values()];
}

export function defineWorkflow(spec: WorkflowSpec): Director {
  const flow = checkFlow(spec);
  const modules = carriedModules(flow);
  return {
    ref: flow.id,
    hash: definitionHash("workflow", flow),
    directors: children(flow),
    ...(spec.tools ? { tools: spec.tools } : {}),
    ...(modules.length > 0 ? { modules } : {}),
    decide: (state, cause) => decideWorkflow(flow, state, cause),
  };
}
