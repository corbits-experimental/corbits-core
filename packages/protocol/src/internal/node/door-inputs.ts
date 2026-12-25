import type { BlobEntry } from "../shapes/blob.ts";
import type { NewEvent, NewInput } from "../events/schema.ts";

// JSON values equal whatever order their keys were written in.
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object") return false;
  if (a === null || b === null || Array.isArray(a) !== Array.isArray(b)) {
    return false;
  }
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
  const keys = Object.keys(x);
  if (keys.length !== Object.keys(y).length) return false;
  return keys.every((key) => Object.hasOwn(y, key) && same(x[key], y[key]));
}

const inputIdOf = (value: { readonly data: unknown }): unknown =>
  (value.data as { readonly inputId?: unknown }).inputId;

// Whether `event` is `copy` as the run's executor appends it: the same
// kind, data and blobs, as the node stored it.
function sameInput(event: NewEvent, copy: NewInput): boolean {
  const kept = (copy as { readonly blobs?: readonly BlobEntry[] }).blobs ?? [];
  return same(event.blobs ?? [], kept) && same(event.data, copy.data);
}

// Why an appended input is not one the run's inbox holds, or undefined
// (E3): an input must be the inbox's copy of it, and an
// `input.refused` must name an input the inbox holds, by id and kind.
export function inputRefusal(
  event: NewEvent,
  inbox: readonly NewInput[],
): string | undefined {
  const inputId = inputIdOf(event);
  const id = String(inputId);
  if (event.kind === "input.refused") {
    const { kind } = event.data;
    const held = inbox.some((c) => c.kind === kind && inputIdOf(c) === inputId);
    return held
      ? undefined
      : `names input ${id} (${kind}), which the run's inbox does not hold: refuse only an input as it was pulled`;
  }
  const copy = inbox.find(
    (c) => c.kind === event.kind && inputIdOf(c) === inputId,
  );
  if (copy === undefined) {
    return `holds input ${id}, which the run's inbox does not: append an input as it was pulled`;
  }
  return sameInput(event, copy)
    ? undefined
    : `is not input ${id} as the run's inbox holds it: append an input as it was pulled`;
}
