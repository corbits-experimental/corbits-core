import {
  Failure,
  parse,
  type RunState,
} from "@corbits-experimental/core-protocol";
import { type } from "arktype";
import {
  Doubted,
  Taken,
  durable,
  type DurableState,
  type Problem,
} from "./format.ts";

// The module's events as whoever wrote them left them. A reader says that one
// cannot be read. An engine goes on: the event still happened, and passed
// over, an end would run a function again whose steps were undone, and a park
// would open its gate a second time.

// A reason that a later version names is one all the same. A key that this one
// does not name is let be, and handed on by nobody.
const Reason = type({ "+": "delete", why: "string", "step?": "string" });

// An executor's state is frozen, and a parse that leaves keys out writes in
// what it is given.
const copied = (one: unknown): unknown => structuredClone(one);

const Shown = type({ problem: Reason });
const Parked = type({
  problem: Reason,
  seen: "number.integer >= 0",
  directorHash: "string",
  "was?": "string",
});
const Ended = type({ error: Failure.onUndeclaredKey("delete") });

const isDoubt = (one: unknown): boolean => parse(Doubted, one).ok;

// What a reader takes from a park and from an end, where that can be read.
export function problemOf(one: unknown): Problem | undefined {
  const read = parse(Shown, copied(one));
  return read.ok ? (read.value.problem as Problem) : undefined;
}
export function errorOf(one: unknown): Failure | undefined {
  const read = parse(Ended, copied(one));
  return read.ok ? read.value.error : undefined;
}

// Whether each event holds what a reader takes from it.
export const isWhole = ({ doubted, parked, ended }: DurableState): boolean =>
  doubted.every((one) => isDoubt(one)) &&
  parked.every((one) => problemOf(one) !== undefined) &&
  ended.every((one) => errorOf(one) !== undefined);

const UNREAD = { code: "unread", message: "how its function ended is unread" };

// The module's state as an engine goes by it.
export function durableState(state: RunState): DurableState {
  const held = durable.read(state);
  return {
    ...held,
    kept: held.kept.filter((one) => parse(Taken, one).ok),
    doubted: held.doubted.filter((one) => isDoubt(one)),
    late: held.late.filter((one) => isDoubt(one)),
    parked: held.parked.map((one) =>
      parse(Parked, copied(one)).ok ? one : ({ seen: 0 } as typeof one),
    ),
    ended: held.ended.map((one) => ({ error: errorOf(one) ?? UNREAD })),
  };
}
