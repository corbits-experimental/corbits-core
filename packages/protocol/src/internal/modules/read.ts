import { absentValues, type AbsentValue } from "../events/positions.ts";
import { formatFailure } from "../events/envelope.ts";
import type { Event } from "../events/schema.ts";
import type { RunState } from "../projections/run-state.ts";
import type { Failure } from "../shapes/misc.ts";
import { moduleFold, readsVersion } from "./fold.ts";
import { classifyKind } from "../events/kinds.ts";
import type { Module } from "./module.ts";
import type { ModuleRef } from "../shapes/module-names.ts";

// A log read by someone who holds `modules`: the run's state, with the
// state of each module held folded beside it, `unknown`, every
// `{ name, version }` the log declares that no module held reads, and
// `absent`, every value the log's blobs name that the events do not hold
//. A module held that does not read every version the
// log declares of it folds none of them (§8.4), nor does one with an event
// among `absent`. An event of a format this reader does not know, and a
// kind that is neither the kernel's nor a declared module's, are refused.
export type RunRead =
  | {
      ok: true;
      state: RunState;
      unknown: readonly ModuleRef[];
      absent: readonly AbsentValue[];
    }
  | { ok: false; error: Failure };

// Every `{ name, version }` the log declares, or why it is not a log this
// reader reads.
function legal(events: readonly Event[]): Failure | ModuleRef[] {
  let declared: readonly ModuleRef[] = [];
  const all = new Map<string, ModuleRef>();
  for (const event of events) {
    const format = formatFailure(event);
    if (format) return format;
    const of = classifyKind(event.kind);
    if (event.kind === "director.resolved") {
      declared = event.data.modules ?? [];
      for (const ref of declared)
        all.set(`${ref.name}@${String(ref.version)}`, ref);
    }
    const known =
      of.type === "kernel" ||
      (of.type === "module" && declared.some((ref) => ref.name === of.module));
    if (!known) {
      const message = `seq ${String(event.seq)}: ${event.kind} is neither a kernel kind nor a kind of a module the run declares`;
      return { code: "unknown-kind", message };
    }
  }
  return [...all.values()];
}

export function readRun(
  events: readonly Event[],
  options: { readonly modules?: readonly Module[] } = {},
): RunRead {
  const modules = options.modules ?? [];
  const declared = legal(events);
  if (!Array.isArray(declared)) return { ok: false, error: declared };
  const unknown = declared.filter(
    (ref) =>
      !modules.some((m) => m.name === ref.name && readsVersion(m, ref.version)),
  );
  const state = moduleFold(modules).fold(events);
  return { ok: true, state, unknown, absent: absentValues(events) };
}
