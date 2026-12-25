import type { Carrier } from "../events/positions.ts";
import { isPosition, type ValueRef } from "../shapes/value-ref.ts";

// What a run's `values.erased` records cover: every
// value of an event at or before `through`, each value `named` lists as
// `<seq> <path>`, and the bytes `blobs` names.
export interface Erased {
  readonly through: number;
  readonly named: ReadonlySet<string>;
  readonly blobs: ReadonlySet<string>;
}

// Whether `event` is the record of a run's whole erasure, which names no
// values and is then the run's last event.
export const erasesWhole = (event: Carrier | undefined): boolean =>
  event?.kind === "values.erased" &&
  (event.data as { values?: unknown }).values === undefined;

// One value of a log as a key.
export const valueKey = (seq: number, path: string): string =>
  `${String(seq)} ${path}`;

// What the records among `events` cover.
export function erasedBy(
  events: readonly (Carrier & { readonly seq?: number })[],
): Erased {
  let through = 0;
  const named = new Set<string>();
  const blobs = new Set<string>();
  for (const event of events) {
    if (event.kind !== "values.erased" || event.seq === undefined) continue;
    const { values } = event.data as { values?: ValueRef[] };
    if (values === undefined) through = Math.max(through, event.seq);
    for (const ref of values ?? []) {
      if (isPosition(ref)) named.add(valueKey(ref.seq, ref.path));
      else blobs.add(ref.blob);
    }
  }
  return { through, named, blobs };
}

export function isErased(
  erased: Erased,
  seq: number | undefined,
  path: string,
): boolean {
  if (seq === undefined) return false;
  return seq <= erased.through || erased.named.has(valueKey(seq, path));
}

// Which of `values` no record among `events` covers yet.
export function unrecorded<V extends ValueRef>(
  events: readonly (Carrier & { readonly seq?: number })[],
  values: readonly V[],
): V[] {
  const erased = erasedBy(events);
  return values.filter((ref) =>
    isPosition(ref)
      ? !isErased(erased, ref.seq, ref.path)
      : erased.through === 0 && !erased.blobs.has(ref.blob),
  );
}
