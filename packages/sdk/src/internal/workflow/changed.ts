import {
  replacedHash,
  type Cause,
  type RunState,
} from "@corbits-experimental/core-protocol";
import type { Draft } from "../decision/draft.ts";
import {
  WORKFLOW_GATE,
  parkedGates,
  type ParkedGate,
} from "../decision/parked.ts";
import type { Flow } from "./definition.ts";
import { CHANGED } from "./record.ts";
import { idOrder, kindOf } from "./steps.ts";
import { begunAs } from "./under-way.ts";
import { primitive } from "./views.ts";

// A run that comes from another version goes on under this one where its log
// fits it. Where it does not, and this one does not take that version over,
// the run is parked: what comes is booked and nothing begins, until a person
// says at a gate that it goes on (rule sdk.workflow.changed). A new hash alone
// asks nobody: it changes with a prompt or the text of a function, and a gate
// at every deployment would be approved unread.

export type Standing =
  // It is under the version it was.
  | { readonly is: "as-ever" }
  // A person, or a version that takes it over, let it go on, or it `isBack`
  // under the version it was parked from.
  | { readonly is: "goes-on"; readonly isBack?: true }
  // It comes from the version `from`, and its log is to be held against this
  // one, which parks it or lets it go on.
  | { readonly is: "tried"; readonly from: string }
  // It waits for a person.
  | { readonly is: "parked" }
  | { readonly is: "denied"; readonly why: string };

// The gate a parked run waits at: this engine's, or the one another director
// left it at.
function parkedAt(state: RunState): ParkedGate | undefined {
  const gates = parkedGates(state);
  return (
    gates.find(({ gateId }) => gateId.startsWith(WORKFLOW_GATE)) ?? gates[0]
  );
}

// How the run stands as `cause` comes. `takes`: whether the version of a hash
// is one taken over.
export function standingOf(
  state: RunState,
  cause: Cause,
  takes: (hash: string) => boolean,
): Standing {
  const gate = parkedAt(state);
  if (gate === undefined) {
    const replaced = replacedHash(state);
    // Every later decision is under the version this head brought.
    if (replaced?.seq !== state.head) return { is: "as-ever" };
    if (takes(replaced.from)) return { is: "goes-on" };
    return { is: "tried", from: replaced.from };
  }
  const { event } = cause as { event?: { kind: string; data: unknown } };
  const answered =
    event?.kind === "input.answer"
      ? (event.data as {
          gateId: string;
          answer: { decision?: string; reason?: string };
        })
      : undefined;
  const answer = answered?.gateId === gate.gateId ? answered.answer : undefined;
  if (answer !== undefined && answer.decision !== "approved") {
    const why = answer.reason ?? "its workflow changed under it";
    return { is: "denied", why };
  }
  const { directorHash: under, wentOnHash: was } = gate.parked;
  const now = state.status.directorHash;
  if (now === was) return { is: "goes-on", isBack: true };
  // Asked before whether it is the version that parked the run, which may
  // have been loaded again to take the other over.
  if (takes(was)) return { is: "goes-on" };
  if (now === under) return { is: answer === undefined ? "parked" : "goes-on" };
  // What the open gate asks about is no longer what would run.
  return { is: "tried", from: was };
}

// Clears what the run was parked at in `state`, as the cause came. Nobody else
// clears another director's.
export function closeGates(d: Draft, state: RunState): void {
  for (const { gateId } of parkedGates(state)) d.clear(gateId);
}

export function deny(d: Draft, why: string): void {
  d.fail({ message: why, code: CHANGED });
}

export interface Misfit {
  readonly stepsNoLongerThere: readonly string[];
  readonly stepsOfAnotherKind: readonly string[];
}

// What of the log the workflow has no place for, or undefined when all fits.
export function misfitOf(d: Draft, flow: Flow): Misfit | undefined {
  const ids = idOrder(d.state.steps);
  const stepsNoLongerThere = ids.filter(
    (id) => primitive(flow, id) === undefined,
  );
  const stepsOfAnotherKind = ids.filter((id) => {
    const [step, def] = [d.state.steps[id]!, primitive(flow, id)];
    if (step.phase !== "running" || def === undefined) return false;
    return !begunAs(d, step).includes(kindOf(def));
  });
  return stepsNoLongerThere.length + stepsOfAnotherKind.length === 0
    ? undefined
    : { stepsNoLongerThere, stepsOfAnotherKind };
}

// Asks a person whether the run goes on. A gate of its own for each change of
// version, so an answer meant for an earlier one names a gate not open.
export function ask(d: Draft, from: string, misfit: Misfit): void {
  const { times = 1 } = replacedHash(d.state) ?? {};
  const { directorHash = "" } = d.state.status;
  const parked = { directorHash, wentOnHash: from };
  const problem = { why: "version", ...misfit };
  const gateId = `${WORKFLOW_GATE}${String(times)}`;
  d.gate(gateId, "approval", { parked }, { problem });
}
