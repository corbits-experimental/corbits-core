import {
  isModuleEvent,
  parse,
  type Cause,
  type Command,
  type RunState,
} from "@corbits-experimental/core-protocol";
import { Draft } from "../decision/draft.ts";
import { isModuleOutcome } from "../decision/outcome.ts";
import { ask, closeGates, deny, misfitOf, standingOf } from "./changed.ts";
import type { Flow } from "./definition.ts";
import { catchUp } from "./goes-on.ts";
import { onCall, onModuleInput } from "./modules.ts";
import { cancel, schedule } from "./schedule.ts";
import { onAnswer, onChildEnded, onOutcome, onTimer } from "./settle.ts";
import { selectorContext } from "./views.ts";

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

export function decideWorkflow(
  flow: Flow,
  takesOver: readonly string[],
  state: RunState,
  cause: Cause,
): Command[] {
  const d = new Draft(state, cause);
  if (cause.type === "input" && cause.event.kind === "input.cancel") {
    cancel(d);
    return d.done();
  }
  if (misfit(d, flow)) return d.done();
  const standing = standingOf(state, cause, (one) => takesOver.includes(one));
  if (standing.is === "denied") {
    deny(d, standing.why);
    return d.done();
  }
  // Even the cause that lets it go on is booked first: what was kept while it
  // was parked came before.
  d.held = standing.is !== "as-ever";
  settle(d, flow, cause);
  // Judged only now, for the cause may have settled what would not fit.
  const problem = standing.is === "tried" ? misfitOf(d, flow) : undefined;
  if (standing.is === "tried" && problem) {
    closeGates(d, state);
    ask(d, standing.from, problem);
  } else if (standing.is === "tried" || standing.is === "goes-on") {
    closeGates(d, state);
    d.held = false;
    catchUp(d, flow, standing.is === "goes-on" && standing.isBack === true);
  }
  schedule(d, flow);
  return d.done();
}
