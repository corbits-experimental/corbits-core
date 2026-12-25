import { valueKey } from "./erased.ts";
import type { Event } from "../events/schema.ts";
import type { LogReader } from "../ports/log-store.ts";
import { moduleFold } from "../modules/fold.ts";
import { classifyKind } from "../events/kinds.ts";
import type { Module } from "../modules/module.ts";
import { runState, type RunState } from "../projections/run-state.ts";
import {
  valueAt,
  withValue,
  absentValues,
  type AbsentValue,
} from "../events/positions.ts";
import type { ValuePosition } from "../shapes/value-ref.ts";

type Fold = (events: readonly Event[], from?: RunState) => RunState;

const mark = (ref: ValuePosition): string =>
  `\u0000held:${String(ref.seq)}:${ref.path}`;

// A stand-in of the value's own JSON type, so the event keeps its shape.
function standIn(value: unknown, token: string): unknown {
  if (typeof value === "string") return token;
  return Array.isArray(value) ? [token] : { [token]: true };
}

function find(value: unknown, marks: Set<string>, found: Set<string>): void {
  if (typeof value === "string") {
    if (marks.has(value)) found.add(value);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  if (value instanceof Map) {
    for (const [key, item] of value) {
      find(key, marks, found);
      find(item, marks, found);
    }
    return;
  }
  if (value instanceof Set || Array.isArray(value)) {
    for (const item of value as Iterable<unknown>) find(item, marks, found);
    return;
  }
  for (const [key, item] of Object.entries(value)) {
    if (marks.has(key)) found.add(key);
    find(item, marks, found);
  }
}

// Which of `values` the run's state holds once `events` are folded onto
// `from`: the values a later decision can still read.
// The kernel never reads into a payload, so a stand-in in a value's place
// is either carried into the state or dropped with it. A module's slot is
// read by its module's reducer, which this cannot judge: it counts as held.
export function heldValues(
  events: readonly Event[],
  values: readonly ValuePosition[],
  fold: Fold = runState.fold,
  from?: RunState,
): ValuePosition[] {
  const bySeq = Map.groupBy(values, (ref) => ref.seq);
  const module = new Set<ValuePosition>();
  const marked = events.map((event) => {
    const refs = bySeq.get(event.seq);
    if (refs === undefined) return event;
    if (classifyKind(event.kind).type === "module") {
      for (const ref of refs) module.add(ref);
      return event;
    }
    let data: unknown = event.data;
    for (const ref of refs) {
      data = withValue(
        data,
        ref.path,
        standIn(valueAt(data, ref.path), mark(ref)),
      );
    }
    return { ...event, data } as Event;
  });
  const found = new Set<string>();
  find(fold(marked, from), new Set(values.map((ref) => mark(ref))), found);
  return values.filter((ref) => module.has(ref) || found.has(mark(ref)));
}

// The absent values of `events` that the run's state holds once they are
// folded with `modules` onto `cached` (or from the start when `events`
// begin at seq 1): what an executor may not decide without (§5.1). One the
// state does not hold was erased once nothing needed it.
export function heldAbsent(
  events: readonly Event[],
  cached: RunState | undefined,
  modules: readonly Module[] | undefined,
): AbsentValue[] {
  const absent = absentValues(events);
  if (absent.length === 0) return absent;
  const fold = (modules ? moduleFold(modules) : runState).fold;
  const from = events[0]?.seq === 1 ? undefined : cached;
  const refs = absent.map((a) => ({ seq: a.seq ?? 0, path: a.path }));
  const held = new Set(
    heldValues(events, refs, fold, from).map((ref) =>
      valueKey(ref.seq, ref.path),
    ),
  );
  return absent.filter(
    ({ seq, path }) => seq !== undefined && held.has(valueKey(seq, path)),
  );
}

// `reader`, keeping every event read through it in `events`, so what a fold
// read can be judged after it.
export function notingReads(
  reader: Pick<LogReader, "read" | "head">,
): Pick<LogReader, "read" | "head"> & { readonly events: Event[] } {
  const events: Event[] = [];
  return {
    events,
    head: (asked, signal) => reader.head(asked, signal),
    read: async (asked, signal) => {
      const read = await reader.read(asked, signal);
      events.push(...read);
      return read;
    },
  };
}
