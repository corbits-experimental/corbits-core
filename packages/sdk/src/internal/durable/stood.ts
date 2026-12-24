import {
  replacedHash,
  type RunState,
} from "@corbits-experimental/core-protocol";
import { parkedGates, type ParkedGate } from "../decision/parked.ts";
import type { Book } from "./book.ts";
import { Changed } from "./changed.ts";
import { isOwn, unknown } from "./records.ts";

// How a run stood as a cause came, from its log alone: what its function was
// handed, and the version it went on under.

// How the run stood before this decision: the last step the function was
// handed, and what a park is to say it came from.
export interface Stood {
  readonly seen: number;
  readonly was: string | undefined;
}

// The settledSeq of the last of its steps the function was handed before
// this decision: a run not parked has been handed all that settled.
function seenOf({ state, d, parkedAt }: Book): number {
  if (parkedAt !== undefined) return d.parked.at(-1)?.seen ?? 0;
  let seen = 0;
  for (const { stepId, phase, settledSeq = 0 } of Object.values(state.steps)) {
    // One let go was handed to nobody, and an undo is no step of its own.
    if (phase === "cancelled" || !isOwn(stepId)) continue;
    seen = Math.max(seen, settledSeq);
  }
  return seen;
}

// The hash the run last went on under, where that is another than the one it
// is under now. Under the version that parked it, it never went on, so a park
// that ends hands on what it said, and two bad deploys do not hide the good
// one. The gate says so, and not the record of the park, which can be erased.
// `others` are the gates another director left it parked at.
function cameFrom(
  { state, parkedAt }: Book,
  others: readonly ParkedGate[],
): string | undefined {
  let hash: string | undefined;
  if (parkedAt !== undefined) {
    const own = state.gates.find(({ gateId }) => gateId === parkedAt);
    hash = own?.parked?.wentOnHash;
  } else if (others[0]) hash = others[0].parked.wentOnHash;
  else {
    // Later decisions under a version come after one it went on in.
    const replaced = replacedHash(state);
    if (replaced?.seq === state.head) hash = replaced.from;
  }
  return hash === state.status.directorHash ? undefined : hash;
}

export const stoodOf = (book: Book, others: readonly ParkedGate[]): Stood => ({
  seen: seenOf(book),
  was: cameFrom(book, others),
});

// The gates another director left the run parked at, such as a workflow
// document: all but that of its last park here.
export const othersGates = ({ state, parkedAt }: Book): ParkedGate[] =>
  parkedGates(state).filter(({ gateId }) => gateId !== parkedAt);

// Whether a parked run's function is tried again: its gate is approved, or
// other code has taken the run.
export function isTried({ cause, state, d }: Book, gateId: string): boolean {
  const { directorHash } = state.status;
  const isApproval =
    cause.type === "input" &&
    cause.event.kind === "input.answer" &&
    cause.event.data.gateId === gateId &&
    cause.event.data.answer.decision === "approved";
  return isApproval || d.parked.at(-1)?.directorHash !== directorHash;
}

// A function is held against its steps, so it is not run where one cannot
// be read, nor handed an output that is not there.
export function checkRead(state: RunState): void {
  const [step] = unknown(state);
  if (step !== undefined) throw new Changed({ why: "unread", step });
}
