// A log another engine, or none, may have written: that of a random run, cut
// off after some cause, with records of its steps spoiled.

import {
  jsonRef,
  refValue,
  type Event,
} from "@corbits-experimental/core-protocol";
import type { Dice } from "./random.ts";

type Json = Readonly<Record<string, unknown>>;
type Spoil = (record: Json) => unknown;

const CALL = { call: { tool: "t", with: {} } };
const ONCE = { attempts: 1, backoffMs: 0 };

// Each makes any record one that cannot be read.
const SPOILS: readonly Spoil[] = [
  () => [1],
  () => "a text",
  () => null,
  () => ({ n: 1 }),
  (record) => ({ ...record, call: CALL.call, now: {} }),
  () => ({ n: 1, call: "t" }),
  () => ({ n: 1, message: [] }),
  () => ({ n: 1, undo: { step: 5 } }),
  (record) => ({ ...record, n: 0 }),
  (record) => ({ ...record, n: "1" }),
  (record) => ({ ...record, n: 1.5 }),
  (record) => ({ ...record, n: null }),
  (record) => ({ ...record, retry: null }),
  (record) => ({ ...record, retry: 3 }),
  (record) => ({ ...record, retry: {} }),
  (record) => ({ ...record, retry: { attempts: 1001, backoffMs: 0 } }),
  (record) => ({ ...record, retry: { attempts: 2, backoffMs: "x" } }),
  (record) => ({ ...record, retry: { ...ONCE, only: 5 } }),
  (record) => ({ ...record, retry: { ...ONCE, unless: [5] } }),
  (record) => ({ ...record, n: 2 ** 53 }),
  (record) => ({ ...record, timeoutMs: 1e300 }),
  (record) => ({ ...record, timeoutMs: 0 }),
  (record) => ({ ...record, timeoutMs: "1000" }),
  (record) => ({ ...record, idempotent: false }),
  ...[
    { call: {} },
    { call: { tool: "t", with: [] } },
    { op: { module: "m" } },
    { child: { with: {} } },
    { child: { director: "d", hash: 5 } },
    { prompt: { source: {}, instructions: "", about: "" } },
    { gate: { type: "vote" } },
    { signal: { name: "input.message" } },
    { signal: { name: "s", of: null } },
    { input: { kind: "input.durable:stop" } },
    { sleep: { ms: -1 } },
    { until: { at: "noon" } },
  ].map((asked) => () => ({ n: 1, ...asked })),
  ...[
    null,
    { gate: { type: "approval" } },
    { ...CALL, now: {} },
    { ...CALL, n: 1 },
    { ...CALL, undo: CALL },
    { ...CALL, retry: [] },
    { ...CALL, retry: {} },
    { call: { tool: "t" } },
    { op: { module: "m", op: "o" }, outputAs: "id" },
    { ...CALL, timeoutMs: -1 },
    { ...CALL, outputAs: "" },
    { ...CALL, outputAs: 1 },
    { step: "a" },
  ].map((undo) => () => ({ n: 1, ...CALL, undo })),
];

// Keys no version names yet, which spoil nothing, and are carried into the
// record of an undo.
function widened(record: Json): Json {
  const { undo, call } = record as { undo?: Json; call?: Json };
  return {
    ...record,
    later: { deep: [1] },
    ...(call ? { call: { ...call, later: 1 } } : {}),
    ...(undo ? { undo: { ...undo, later: "x" } } : {}),
  };
}

export interface Spoiled {
  readonly log: object[];
  // The steps whose record can no longer be read, in the order begun.
  readonly unread: readonly string[];
}

const isCause = ({ kind }: Event): boolean =>
  /^(?:input|outcome)\./u.test(kind) && kind !== "input.refused";

export function spoiled(dice: Dice, whole: readonly Event[]): Spoiled {
  // What a cause brought stands in the log whole, so it is cut before one.
  const cuts = whole.flatMap((e, at) => (isCause(e) ? [at] : []));
  const log = whole.slice(0, cuts.length > 0 ? dice.pick(cuts) : whole.length);
  const steps = log.flatMap((e) =>
    e.kind === "step.started" ? [e.data.stepId as string] : [],
  );
  const chosen = new Map(
    [...new Set(steps)]
      .filter(() => dice.may(0.4))
      .map((id) => [id, dice.pick(SPOILS)]),
  );
  const respelled = (
    data: Extract<Event, { kind: "step.started" }>["data"],
  ) => {
    const spoil = chosen.get(data.stepId) ?? widened;
    return { ...data, input: jsonRef(spoil(refValue(data.input) as Json)) };
  };
  const written = log.map((event) => {
    const { kind, causationId } = event;
    const data = kind === "step.started" ? respelled(event.data) : event.data;
    return causationId === undefined
      ? { kind, data }
      : { kind, data, causationId };
  });
  return { log: written, unread: [...chosen.keys()] };
}
