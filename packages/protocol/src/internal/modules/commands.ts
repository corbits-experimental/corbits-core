import type { Cause, Command, Director } from "./director.ts";
import { PORT_OPS } from "../events/port-ops.ts";
import {
  isDecisionEvent,
  type Event,
  type DecisionDraft,
} from "../events/schema.ts";
import { UNSERVED_CODES } from "../shapes/failure-codes.ts";
import { moduleCommandProblem } from "./serve.ts";
import type { RunState } from "../projections/run-state.ts";
import type { Failure } from "../shapes/misc.ts";
import { TERMINAL_KINDS } from "../projections/terminal.ts";

const OWNED: ReadonlySet<string> = new Set([
  ...TERMINAL_KINDS,
  "director.resolved",
]);

function isPortOp(port: string, op: string): boolean {
  if (!Object.hasOwn(PORT_OPS, port)) return false;
  const ops = (PORT_OPS as Readonly<Record<string, object>>)[port];
  return ops !== undefined && Object.hasOwn(ops, op);
}

// Why a director may not append `event`, or undefined.
function appendProblem(event: DecisionDraft): string | undefined {
  const { kind } = event;
  // The guard reads only `kind`, which a draft has.
  if (!isDecisionEvent(event as unknown as Event)) {
    return `append of ${kind}, which is not a decision`;
  }
  // A run ends through `complete` and `fail`, or a cancel; the director
  // that ran is the executor's to name.
  if (OWNED.has(kind)) return `append of ${kind}, which the executor appends`;
  // An erasure is the node's record of an operator's order (§3.7).
  if (kind === "values.erased")
    return `append of ${kind}, which the node appends`;
  return undefined;
}

// Why an executor refuses one command, or undefined. A module's command must
// name a module the director carries and fit its shape.
function commandProblem(
  command: Command,
  director: Director,
): string | undefined {
  switch (command.type) {
    case "module":
      return moduleCommandProblem(director, command);
    case "append":
      return appendProblem(command.event);
    case "issue":
      return isPortOp(command.port, command.op)
        ? undefined
        : `issue for ${command.port}.${command.op}, which is not in PORT_OPS`;
    case "fail":
      // A run no executor took in time is failed so by the node alone (§3.1).
      return UNSERVED_CODES.has(command.error.code ?? "")
        ? `fail with code ${String(command.error.code)}, which the node gives`
        : undefined;
    default:
      return undefined;
  }
}

// Why an executor refuses a director's command list, or undefined: the first
// problem in the list's order.
export function checkCommands(
  commands: readonly Command[],
  director: Director,
): string | undefined {
  const terminals = commands.filter(
    (c) => c.type === "complete" || c.type === "fail",
  ).length;
  if (terminals > 1) return "more than one complete or fail";
  for (const command of commands) {
    const problem = commandProblem(command, director);
    if (problem !== undefined) return problem;
  }
  return undefined;
}

// What was thrown, as a message, whatever was thrown: an Error's message,
// else its string form, else its type when even that throws (a value
// whose `toString` throws must not escape the guard reporting it).
export function thrownMessage(thrown: unknown): string {
  if (thrown instanceof Error) return thrown.message;
  try {
    return String(thrown);
  } catch {
    return `a thrown ${typeof thrown}`;
  }
}

// A director's bug ends its run rather than wedging it: a `decide` that
// throws is the run's failure, and the cause it was deciding on stays in
// the batch, so an outcome is never lost.
export function decideSafely(
  director: Director,
  state: RunState,
  cause: Cause,
): Command[] | Failure {
  try {
    return director.decide(state, cause);
  } catch (error) {
    const what = cause.type === "started" ? "started" : cause.event.kind;
    const why = thrownMessage(error);
    const message = `director ${director.ref} threw deciding ${what}: ${why}`;
    return { message, code: "director-error" };
  }
}
