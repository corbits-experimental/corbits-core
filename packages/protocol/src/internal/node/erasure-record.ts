import { isEmpty, payloadPaths, valueAt } from "../events/positions.ts";
import { valueEntries } from "../blobs/spill.ts";
import type { Event } from "../events/schema.ts";
import type { Draft } from "./node-task.ts";
import { refuse, type Failure } from "../shapes/misc.ts";
import {
  isPosition,
  type ValuePosition,
  type ValueRef,
} from "../shapes/value-ref.ts";

// What an erasure reads of a run's log and writes to it:
// the values it can and cannot take, and its record.

// Who ordered an erasure, as the node authenticated them: the record names
// them.
export interface EraseOptions {
  readonly principal?: string;
  readonly signal?: AbortSignal;
}

export const named = (ref: ValueRef): string =>
  isPosition(ref) ? `seq ${String(ref.seq)} ${ref.path}` : `blob ${ref.blob}`;

// The record of an erasure, which the node appends under the run's lease at
// the head it read, before any content goes, so every process that reads
// the run from then on reads the values absent; `values` absent, every
// value at or before it. A head that moved is `run-busy`: an executor
// appended since.
export function erasureRecord(
  values: readonly ValueRef[] | undefined,
  principal: string | undefined,
): Draft {
  return {
    kind: "values.erased",
    data: {
      ...(values === undefined ? {} : { values }),
      ...(principal === undefined ? {} : { principal }),
    },
  } as Draft;
}

// Each value of `events` held in its event rather than in a blob: what no
// erasure can take out of a log that is never changed. A value position
// holding nothing, or the empty value of its type, holds no value.
export function inlineValues(events: readonly Event[]): ValuePosition[] {
  return events.flatMap((event) => {
    const spilled = new Set(valueEntries(event).map(({ path }) => path));
    return payloadPaths(event).flatMap((path) => {
      const value = valueAt(event.data, path);
      const none = value === undefined || value === null || isEmpty(value);
      return none || spilled.has(path) ? [] : [{ seq: event.seq, path }];
    });
  });
}

// Whether the last event already records the whole run erased: a retry
// that finds it deletes what is left and appends nothing.
export const recorded = (events: readonly Event[]): boolean => {
  const last = events.at(-1);
  return (
    last?.kind === "values.erased" &&
    (last.data as { values?: unknown }).values === undefined
  );
};

// The blob of each value, or why one cannot be erased: it is in its event,
// which is never changed (`over` the node's spill threshold), or it is no
// value of the run.
export function blobsOf(
  events: readonly Event[],
  values: readonly ValuePosition[],
  over: number,
): string[] | { ok: false; error: Failure } {
  const runId = events[0]?.runId;
  const ids: string[] = [];
  for (const ref of values) {
    const event = events[ref.seq - 1];
    const entry =
      event && valueEntries(event).find(({ path }) => path === ref.path);
    if (entry !== undefined) {
      ids.push(entry.blob);
      continue;
    }
    if (event === undefined || !payloadPaths(event).includes(ref.path)) {
      return refuse(
        "invalid-request",
        `${named(ref)} is not a value of run ${runId}`,
      );
    }
    const listed = (event.blobs ?? []).find(
      (e) => e.mediaType !== undefined && e.path === ref.path,
    );
    const bytes = listed
      ? `; the bytes it lists are erasable by their blob, { blob: "${listed.blob}" }`
      : "; bytes are erasable by their blob, { blob }, at any threshold";
    return refuse(
      "invalid-request",
      `${named(ref)} is in its event, not in a blob, and an event is never changed: this node keeps values of up to ${String(over)} bytes in their events; a node whose values must be erasable spills them all (spill: { over: 0 }) from a run's first event${bytes}`,
    );
  }
  return ids;
}

// Why one of `blobs` cannot be erased by name, or undefined: an erasure by
// blob takes bytes, so the run must list it as bytes and nowhere as a
// spilled value, which goes only with its position and the state's leave.
export function unnamedBytes(
  events: readonly Event[],
  blobs: readonly string[],
): { ok: false; error: Failure } | undefined {
  const runId = events[0]?.runId;
  const entries = events.flatMap((event) => event.blobs ?? []);
  for (const blob of blobs) {
    const listed = entries.filter((entry) => entry.blob === blob);
    if (listed.some((entry) => entry.mediaType === undefined)) {
      return refuse(
        "invalid-request",
        `blob ${blob} holds a value run ${runId} spilled, not bytes: erase the value by its position, { seq, path }`,
      );
    }
    if (listed.length === 0) {
      return refuse(
        "invalid-request",
        `no event of run ${runId} lists blob ${blob} as bytes`,
      );
    }
  }
  return undefined;
}
