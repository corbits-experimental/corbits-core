import type {
  Command,
  Director,
  GateView,
} from "@corbits-experimental/core-protocol";
import { WORKFLOW_GATE } from "../decision/parked.ts";
import type { Serving } from "./serving.ts";

/** Whether a run waits here for who wrote its workflow: what it did is not what its function does now. */
export const isStuck = ({ parked }: Pick<GateView, "parked">): boolean =>
  parked !== undefined;

type Stuck = Pick<GateView, "gateId" | "parked" | "request">;

/** What a stuck gate says is wrong: nothing where another engine asked in its own words, or where the request was erased. */
export function problemOf({ request }: Stuck): {
  readonly why?: string;
  readonly step?: string;
  readonly stepsNoLongerThere?: readonly string[];
  readonly stepsOfAnotherKind?: readonly string[];
} {
  const { problem } = (request ?? {}) as { problem?: object };
  return problem ?? {};
}

// The hash a stuck run went on under before, where that is another.
const wasOf = ({ parked }: Stuck): string | undefined =>
  parked?.wentOnHash === parked?.directorHash ? undefined : parked?.wentOnHash;

// A workflow of steps has no function to run again: a yes goes on under its steps as they now are.
function stepsReason(ref: string, gate: Stuck): string {
  const { stepsNoLongerThere = [], stepsOfAnotherKind = [] } = problemOf(gate);
  const named = [
    ["no longer has", stepsNoLongerThere],
    ["has as another kind of step", stepsOfAnotherKind],
  ] as const;
  const which = named
    .filter(([, steps]) => steps.length > 0)
    .map(([how, steps]) => ` It ${how}: ${steps.join(", ")}.`)
    .join("");
  return `this version of ${ref} does not fit the steps that the run did or is in.${which} Approved, the run goes on in this version, and every step of it that the run has not done is run, one that only has a new name too. Denied, the run fails, and nothing it did is undone. To have it end as it began, put the version from before into previous and start again, then approve.`;
}

/** Why such a run waits, and what to do before anybody says yes to it. */
export function stuckReason(ref: string, gate: Stuck): string {
  if (gate.gateId.startsWith(WORKFLOW_GATE)) return stepsReason(ref, gate);
  const { step } = problemOf(gate);
  const at = step === undefined ? "" : ` (at the step ${step})`;
  const [what, first] = wasOf(gate)
    ? [
        `this version of ${ref} does not do what the run did in the one it began in`,
        "Put that one into previous",
      ]
    : [
        `${ref} no longer does what the run did, and its version is the same: it was changed, or it reads a clock or a random number outside a step`,
        "Give the changed one a new version, with the one from before in previous",
      ];
  return `${what}${at}. ${first} and start again, then approve, and the run goes on. Approved without that, this is only asked again. Denied, the run ends and what it did is undone.`;
}

function tellStuck(ref: string, cycle: Serving, all: readonly Command[]): void {
  for (const c of all) {
    if (c.type !== "append" || c.event.kind !== "gate.opened") continue;
    const gate = c.event.data;
    if (!isStuck(gate)) continue;
    cycle.warn(
      `stuck:${ref}:${wasOf(gate) ?? ""}`,
      `run ${cycle.runId} waits at ${gate.gateId}: ${stuckReason(ref, gate)}`,
    );
  }
}

/** A workflow that tells who runs it when a run gets stuck. Before that nobody can know: its function is no part of its hash. */
export const tellingStuck = (d: Director, cycle: Serving): Director =>
  "version" in d
    ? {
        ...d,
        decide: (state, cause) => {
          const all = d.decide(state, cause);
          tellStuck(d.ref, cycle, all);
          return all;
        },
      }
    : d;
