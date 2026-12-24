import { type, type Type } from "arktype";
import { EventId, IntentId } from "../shapes/ids.ts";
import { Failure } from "../shapes/misc.ts";
import { DECISIONS, UNCAUSED, type DecisionEvent } from "./decisions.ts";
import { ENVELOPE, formatFailure, type DistributiveOmit } from "./envelope.ts";
import {
  INPUTS,
  type InputEvent,
  type NewInput as KernelInput,
} from "./inputs.ts";
import type { IntentEvent, OutcomeEvent } from "./intents.ts";
import { PORT_OP_SCHEMAS } from "./port-ops.ts";
import { lazy, once } from "../lazy.ts";
import {
  classifyKind,
  isModuleKind,
  MODULE_WRAPPERS,
  type ModuleEvent,
  type ModuleIntentEvent,
  type ModuleNewInput,
  type ModuleOutcomeEvent,
} from "./module-events.ts";

// The kernel's events and a module's, which the kernel knows only by class
// and wrapper. The union stays closed: a module event is
// one of four generic members, so a kernel kind narrows as it always has.
export type Event =
  DecisionEvent | IntentEvent | OutcomeEvent | InputEvent | ModuleEvent;
export type EventKind = Event["kind"];
// The store assigns `seq`; the writer sets `v` and `at`, so a log records
// the format it was written in and when the executor decided, not when a
// store happened to write.
export type NewEvent = DistributiveOmit<Event, "seq">;
export type NewInput = KernelInput | ModuleNewInput;
// What a director appends of the kernel's decisions: the executor owns
// every envelope field.
export type DecisionDraft = DistributiveOmit<
  DecisionEvent,
  "seq" | "at" | "v" | "runId" | "id" | "actor" | "causationId"
>;

// What every parse returns, so no caller handles the schema library's own
// error type.
export type Parsed<T> =
  { ok: true; value: T } | { ok: false; issues: string[] };

// Typed by the schema's own inference.
export function parse<S extends Type>(
  schema: S,
  value: unknown,
): Parsed<S["infer"]> {
  // A schema that transforms nothing answers a value it allows with that
  // value, and `allows` is arktype's compiled check without the bookkeeping
  // that builds messages, several times faster on a large event; only a
  // refusal needs the messages.
  if (!schema.internal.includesTransform && schema.allows(value)) {
    return { ok: true, value: value as S["infer"] };
  }
  const out = schema(value) as S["infer"] | type.errors;
  if (out instanceof type.errors) {
    return { ok: false, issues: out.map((error) => error.message) };
  }
  return { ok: true, value: out };
}

type Fields = Readonly<Record<string, unknown>>;

// Every variant's schema by kind, a module's by class: the envelope's fields
// spread beside the kind's own, each shape closed where it is defined, so a
// stray key is named wherever it is. A `causationId` is required on an
// outcome, which names its intent, and taken on a decision, whose cause
// `validateTransition` requires; `UNCAUSED` decisions, intents and inputs
// have no cause in the log, so their shapes refuse one.
function variants(envelope: Fields): Map<string, Type> {
  const all = new Map<string, Type>();
  const { "causationId?": _optional, ...uncaused } = envelope;
  const caused = { ...uncaused, causationId: EventId };
  const add = (fields: Fields, kind: unknown, data: unknown): Type =>
    type({ ...fields, kind, data } as never) as Type;
  for (const [kind, data] of Object.entries(DECISIONS)) {
    const fields = UNCAUSED.has(kind) ? uncaused : envelope;
    all.set(kind, add(fields, type.unit(kind), data));
  }
  for (const [kind, data] of Object.entries(INPUTS)) {
    all.set(kind, add(uncaused, type.unit(kind), data));
  }
  const byClass: Readonly<Record<keyof typeof MODULE_WRAPPERS, Fields>> = {
    decision: envelope,
    intent: uncaused,
    outcome: caused,
    input: uncaused,
  };
  for (const [cls, wrapper] of Object.entries(MODULE_WRAPPERS)) {
    const fields = byClass[cls as keyof typeof MODULE_WRAPPERS];
    all.set(cls, add(fields, wrapper.kind, wrapper.data));
  }
  for (const [port, ops] of Object.entries(PORT_OP_SCHEMAS)) {
    for (const [op, schema] of Object.entries(ops)) {
      const intent = `intent.${port}.${op}`;
      const data = { "+": "reject", intentId: IntentId, input: schema.issued };
      all.set(intent, add(uncaused, type.unit(intent), data));
      const result = type.or(
        { "+": "reject", ok: "true", output: schema.recorded as Type },
        { "+": "reject", ok: "false", error: Failure },
      );
      const outcome = `outcome.${port}.${op}`;
      const answer = { "+": "reject", intentId: IntentId, result };
      all.set(outcome, add(caused, type.unit(outcome), answer));
    }
  }
  return all;
}

// One union of every member at once: arktype finds the discriminant once,
// where chaining `.or` recomputes it for every member added.
function union(members: Iterable<Type>): Type {
  return (type.or as (...all: Type[]) => Type)(...members);
}

const { seq: _seq, ...NEW_ENVELOPE } = ENVELOPE;

const eventVariants = once(() => variants(ENVELOPE));
const newEventVariants = once(() => variants(NEW_ENVELOPE));

// Each schema shares its name with the type it checks, as every exported
// shape does. The unions are built on first use (lazy.ts); they are the
// published form, and a parse checks the one variant its kind names.
export const Event: Type<Event> = lazy(
  () => union(eventVariants().values()) as unknown as Type<Event>,
);

export const NewEvent: Type<NewEvent> = lazy(
  () => union(newEventVariants().values()) as unknown as Type<NewEvent>,
);

// An input its node spilled names its blobs as an event does.
const SPILLED = { "blobs?": ENVELOPE["blobs?"] };

// What may be pushed: every kernel input but the executor's record, and a
// module's input in its wrapper.
const inputVariants = once(
  (): Map<string, Type> =>
    new Map([
      ...Object.entries(INPUTS)
        .filter(([kind]) => kind !== "input.refused")
        .map(([kind, data]): [string, Type] => [
          kind,
          type({
            "+": "reject",
            kind: type.unit(kind),
            data,
            ...SPILLED,
          } as never) as Type,
        ]),
      [
        "input",
        type({
          "+": "reject",
          ...MODULE_WRAPPERS.input,
          ...SPILLED,
        } as never) as Type,
      ],
    ]),
);

export const NewInput: Type<NewInput> = lazy(
  () => union(inputVariants().values()) as unknown as Type<NewInput>,
);

// The variant a value's kind names: a kernel kind's own, a module kind's
// class wrapper, or none.
function variantOf(table: Map<string, Type>, value: unknown): Type | string {
  const kind = (value as { kind?: unknown } | null)?.kind;
  if (typeof kind !== "string") return "kind must be a string";
  const of = classifyKind(kind);
  const found =
    of.type === "unknown"
      ? undefined
      : table.get(of.type === "kernel" ? kind : of.class);
  return found ?? `kind ${kind} is not one this takes`;
}

// Read in the order a reader in another language reads:
// the format first, then the one variant the kind names.
// The deepest any value may nest: arrays and objects
// along one path, the outermost counted. A reader in any language can walk
// a value this deep on its stack.
export const MAX_DEPTH = 64;

// Whether `value` nests deeper than MAX_DEPTH, found without recursion so
// a value however deep is measured, not walked into a stack overflow.
export function nestsTooDeep(value: unknown): boolean {
  const stack: [unknown, number][] = [[value, 1]];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    const [at, depth] = next;
    if (typeof at !== "object" || at === null) continue;
    if (depth > MAX_DEPTH) return true;
    for (const inner of Object.values(at)) stack.push([inner, depth + 1]);
  }
  return false;
}

function parseByKind<T>(
  table: Map<string, Type>,
  value: unknown,
  versioned = true,
): Parsed<T> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { ok: false, issues: ["must be an object"] };
  }
  if (nestsTooDeep(value)) {
    const issue = `nests deeper than ${String(MAX_DEPTH)} arrays and objects`;
    return { ok: false, issues: [issue] };
  }
  const format = versioned && formatFailure(value as { v?: unknown });
  if (format) return { ok: false, issues: [format.message] };
  const variant = variantOf(table, value);
  if (typeof variant === "string") return { ok: false, issues: [variant] };
  return parse(variant, value) as Parsed<T>;
}

export function parseEvent(value: unknown): Parsed<Event> {
  return parseByKind(eventVariants(), value);
}

// A log as JSON Lines, one event a line, blank lines skipped: every event,
// or the issues of the first line that is not one, naming the line.
export function parseLog(jsonl: string): Parsed<Event[]> {
  const log: Event[] = [];
  for (const [i, line] of jsonl.split("\n").entries()) {
    if (line.trim() === "") continue;
    const where = `line ${String(i + 1)}`;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      return { ok: false, issues: [`${where}: not JSON`] };
    }
    const parsed = parseEvent(value);
    if (!parsed.ok) {
      return { ok: false, issues: parsed.issues.map((m) => `${where}: ${m}`) };
    }
    log.push(parsed.value);
  }
  return { ok: true, value: log };
}

export function parseNewEvent(value: unknown): Parsed<NewEvent> {
  return parseByKind(newEventVariants(), value);
}

// What an inbox carries: an input before the executor gives it an envelope.
export function parseNewInput(value: unknown): Parsed<NewInput> {
  return parseByKind(inputVariants(), value, false);
}

// The kernel's own events of each class: a module kind holds a colon, which
// no kernel kind does; `isModuleEvent` and `classOf` tell
// a module's apart.
const kernelKind = (event: Event, prefix: string): boolean =>
  event.kind.startsWith(prefix) && !isModuleKind(event.kind);

export function isIntentEvent(event: Event): event is IntentEvent {
  return kernelKind(event, "intent.");
}

export function isOutcomeEvent(event: Event): event is OutcomeEvent {
  return kernelKind(event, "outcome.");
}

export function isInputEvent(event: Event): event is InputEvent {
  return kernelKind(event, "input.");
}

export function isDecisionEvent(event: Event): event is DecisionEvent {
  return (
    !isModuleKind(event.kind) &&
    !isIntentEvent(event) &&
    !isOutcomeEvent(event) &&
    !isInputEvent(event)
  );
}

export function isModuleEvent(event: Event): event is ModuleEvent {
  return isModuleKind(event.kind);
}

// Any intent in flight, a kernel port's or a module's.
export type AnyIntentEvent = IntentEvent | ModuleIntentEvent;

export function isAnyIntent(event: Event): event is AnyIntentEvent {
  return event.kind.startsWith("intent.");
}

export function isAnyOutcome(
  event: Event,
): event is OutcomeEvent | ModuleOutcomeEvent {
  return event.kind.startsWith("outcome.");
}
