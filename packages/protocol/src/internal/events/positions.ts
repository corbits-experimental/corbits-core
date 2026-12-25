import type { BlobEntry } from "../shapes/blob.ts";
import { PARENT_TRIGGER } from "../shapes/child-link.ts";
import { classifyKind, type EventClass } from "./kinds.ts";

// What spilling reads of an event, stored or new: its kind, its data and
// the values of the data already in blobs.
export interface Carrier {
  readonly kind: string;
  readonly data: unknown;
  readonly blobs?: readonly BlobEntry[];
}

// A module's one slot per class, spilled whole and never looked into: the
// kernel does not read a module's payload.
const MODULE_SLOT: Readonly<Record<EventClass, string>> = {
  decision: "/data",
  intent: "/input",
  outcome: "/result/output",
  input: "/data",
};

const RESULT = ["/result/content", "/result/detail", "/result/pending/request"];
const MESSAGE = ["/content", "/payload", "/attachments"];
const under = (prefix: string, paths: readonly string[]): string[] =>
  paths.map((path) => `${prefix}${path}`);

// The kernel's payload positions by kind: the values it carries and never
// reads, a failure's message among them wherever a failure is stored, its
// code staying structure. Everything else in an event is structure and
// stays in the log, and erasure never touches it.
const PAYLOADS: Readonly<Record<string, readonly string[]>> = {
  "run.started": ["/trigger/payload"],
  "run.completed": ["/output/ref"],
  "run.failed": ["/error/message"],
  "step.started": ["/input/ref"],
  "step.completed": ["/output/ref"],
  "step.failed": ["/error/message"],
  "child.spawned": ["/input/ref"],
  "child.cancelRequested": ["/input/data"],
  "message.sent": under("/message", MESSAGE),
  "gate.opened": ["/request", "/call/arguments"],
  "turn.appended": ["/turn/content"],
  "turn.compacted": ["/summary"],
  "intent.inference.complete": ["/input/turns"],
  "intent.tools.run": ["/input/call/arguments"],
  "intent.isolation.call": ["/input/call/arguments"],
  "intent.access.decide": ["/input/context"],
  "intent.messaging.send": under("/input/message", MESSAGE),
  "outcome.inference.complete": ["/result/output/turn/content"],
  "outcome.tools.run": under("/result/output", RESULT),
  "outcome.isolation.call": under("/result/output", RESULT),
  "outcome.access.decide": ["/result/output/request"],
  "input.message": under("/message", MESSAGE),
  "input.signal": ["/payload"],
  "input.childEnded": ["/end/output/ref", "/end/error/message"],
  "input.answer": ["/answer/content"],
  "input.refused": ["/message"],
};

// A failed call's words, which may quote what it was given: every outcome's,
// a kernel port's or a module's, beside its result's positions.
const FAILED = "/result/error/message";

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;

// A child's trigger keeps the link the kernel reads (`parentOf`): only the
// value it passes is payload.
export function payloadPaths(event: Carrier): readonly string[] {
  const { kind, data } = event;
  const trigger = field(data, "trigger");
  if (kind === "run.started" && field(trigger, "type") === PARENT_TRIGGER) {
    return ["/trigger/payload/input/ref"];
  }
  const of = classifyKind(kind);
  const slot = of.type === "module" ? [MODULE_SLOT[of.class]] : [];
  const own = [...slot, ...(PAYLOADS[kind] ?? [])];
  return of.type !== "unknown" && of.class === "outcome"
    ? [...own, FAILED]
    : own;
}

// RFC 6901: `~1` is `/` and `~0` is `~` in a key.
function keys(path: string): string[] {
  return path
    .split("/")
    .slice(1)
    .map((key) => key.replaceAll("~1", "/").replaceAll("~0", "~"));
}

export function valueAt(data: unknown, path: string): unknown {
  let value = data;
  for (const key of keys(path)) value = field(value, key);
  return value;
}

// A copy of `data` with `value` at `path`, which exists in it; nothing given
// is changed, since a store may hand out its own frozen events.
export function withValue(
  data: unknown,
  path: string,
  value: unknown,
): unknown {
  const set = (at: unknown, [key, ...rest]: string[]): unknown => {
    if (key === undefined) return value;
    const copy = (
      Array.isArray(at) ? [...at] : { ...(at as object) }
    ) as Record<string, unknown>;
    copy[key] = set(copy[key], rest);
    return copy;
  };
  return set(data, keys(path));
}

export type Spillable = string | readonly unknown[] | object;

// Only a string, an array or an object leaves the log: the empty value of
// its type is what stays.
export const isSpillable = (value: unknown): value is Spillable =>
  typeof value === "string" || (typeof value === "object" && value !== null);

export function emptyOf(value: Spillable): Spillable {
  if (typeof value === "string") return "";
  return Array.isArray(value) ? [] : {};
}

export const isEmpty = (value: unknown): boolean =>
  value === "" ||
  (typeof value === "object" &&
    value !== null &&
    Object.keys(value).length === 0);

// Why `event` is not in its stored form, or undefined:
// each entry of its `blobs` is at one of its payload positions; a JSON
// value's is named once there and holds the empty value of its type, a
// bytes value's names its blob once at that position.
export function storedForm(event: Carrier): string | undefined {
  const positions = new Set(payloadPaths(event));
  const seen = new Set<string>();
  for (const { path, blob, mediaType } of event.blobs ?? []) {
    if (!positions.has(path)) {
      return `blobs names ${path}, which is not a payload of ${event.kind}`;
    }
    const key = mediaType === undefined ? path : `${path} ${blob}`;
    if (seen.has(key)) return `blobs names ${path} twice`;
    seen.add(key);
    if (mediaType !== undefined) continue;
    const value = valueAt(event.data, path);
    if (!isSpillable(value) || !isEmpty(value)) {
      return `data${path.replaceAll("/", ".")} must be empty, its value in the blob blobs names: append an event as stored`;
    }
  }
  return undefined;
}

// The entries of `event` that name a JSON value moved out of the log, not a
// bytes value, which stays where it is.
export const valueEntries = (event: Carrier): BlobEntry[] =>
  (event.blobs ?? []).filter(({ mediaType }) => mediaType === undefined);

// The entries of `event` that list bytes a payload names.
export const bytesEntries = (event: Carrier): BlobEntry[] =>
  (event.blobs ?? []).filter(({ mediaType }) => mediaType !== undefined);

// A value whose blob a reader could not get: erased, or never there. `seq`
// is absent for an input not yet in a log.
export interface AbsentValue {
  readonly seq?: number;
  readonly kind: string;
  readonly path: string;
  readonly blob: string;
}

// Every value `events` name that holds the empty value of its type: what a
// reader of stored events lacks, and after filling, what was not there.
export function absentValues(
  events: readonly (Carrier & { readonly seq?: number })[],
): AbsentValue[] {
  return events.flatMap((event) =>
    valueEntries(event)
      .filter(({ path }) => isEmpty(valueAt(event.data, path)))
      .map(({ path, blob }): AbsentValue => {
        const { seq, kind } = event;
        return seq === undefined
          ? { kind, path, blob }
          : { seq, kind, path, blob };
      }),
  );
}

// Whether an event holds a value its `blobs` names: it has been filled, and
// is no longer what its chain covers.
export function isFilled(event: Carrier): boolean {
  return valueEntries(event).some(
    ({ path }) => !isEmpty(valueAt(event.data, path)),
  );
}
