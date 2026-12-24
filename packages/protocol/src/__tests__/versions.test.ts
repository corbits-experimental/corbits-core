import { expect, test } from "bun:test";
import { type } from "arktype";
import {
  defineModule,
  directorRegistry,
  FORMAT,
  moduleFold,
  moduleRefusal,
  moduleSchema,
  pickDirector,
  type Director,
  type Event,
} from "../index.ts";

// Which version of a director a run is under,
// and which versions of a module a reader reads.

const director = (ref: string, hash: string, more = {}): Director => ({
  ref,
  hash,
  decide: () => [],
  ...more,
});

test("`pickDirector` answers the director holding the exact hash, among `directors` or `previous`; for a hash not held, or no hash, the director of that ref among `directors`, never one of `previous` [director-version.pick#no-hash][director-version.pick#held][director-version.pick#not-held]", () => {
  const v1 = { ref: "order", hash: "h1" };
  const v2 = { ref: "order", hash: "h2" };
  expect(pickDirector([v2], [v1], "order", "h1")).toBe(v1);
  expect(pickDirector([v2], [v1], "order", "h2")).toBe(v2);
  expect(pickDirector([v2], [v1], "order", "h0")).toBe(v2);
  expect(pickDirector([v2], [v1], "order")).toBe(v2);
  // `previous` is never given a run naming no hash, nor a hash it lacks.
  expect(pickDirector([], [v1], "order")).toBeUndefined();
  expect(pickDirector([], [v1], "order", "h0")).toBeUndefined();
});

test("`pickDirector` answers the version a parked run last went on under before the one it is under, where that is held, in `previous` too [director-version.pick#parked]", () => {
  const v1 = { ref: "order", hash: "h1" };
  const v2 = { ref: "order", hash: "h2" };
  const v3 = { ref: "order", hash: "h3" };
  expect(pickDirector([v2], [v1], "order", "h2", "h1")).toBe(v1);
  expect(pickDirector([v3], [v2, v1], "order", "h2", "h1")).toBe(v1);
  expect(pickDirector([], [v1], "order", "h2", "h1")).toBe(v1);
  expect(pickDirector([v2], [], "order", "h2", "h1")).toBe(v2);
  expect(pickDirector([v3], [], "order", "h2", "h1")).toBe(v3);
  expect(pickDirector([], [v3], "order", "h2", "h1")).toBeUndefined();
});

test("a registry holds several hashes of one ref in `previous`, and resolves a child's hash to the version the old parent carries in its `directors`, so the children of a run kept on an old version start on the versions that version carries [director-version.previous.several][director-version.children][director-version.pick#held]", async () => {
  const child1 = director("child", "c1");
  const old = [
    director("order", "h0"),
    director("order", "h1", { directors: [child1] }),
  ];
  const current = director("order", "h2", {
    directors: [director("child", "c2")],
  });
  const resolve = directorRegistry([current], old);
  expect((await resolve("order", "h1"))?.hash).toBe("h1");
  expect((await resolve("order", "h0"))?.hash).toBe("h0");
  expect((await resolve("order"))?.hash).toBe("h2");
  expect(await resolve("child", "c1")).toBe(child1);
  expect((await resolve("child"))?.hash).toBe("c2");
});

const Charge = type({ chargeId: "string", cents: "number" });

const paymentsV1 = defineModule({
  name: "payments",
  events: { charged: Charge },
});
const paymentsV2 = defineModule({
  name: "payments",
  version: 2,
  events: { charged: Charge },
});
const readsV1 = defineModule({
  name: "payments",
  version: 2,
  reads: [1],
  events: { charged: Charge },
  state: {
    init: () => [] as number[],
    reduce: (state, event) => [...state, event.version],
  },
});

let seq = 0;
function logged(kind: string, data: unknown): Event {
  seq += 1;
  return {
    v: FORMAT,
    runId: "r",
    seq,
    id: `e${String(seq)}`,
    at: "2026-12-09T10:00:00.000Z",
    actor: { executorId: "x", lease: 1 },
    kind,
    data,
  } as Event;
}

// A run of payments@1 that a deploy moved to payments@2.
function migrated(): Event[] {
  seq = 0;
  const resolved = (version: number): Event =>
    logged("director.resolved", {
      directorRef: "order",
      directorHash: `h${String(version)}`,
      modules: [{ name: "payments", version }],
    });
  const charged = { data: { chargeId: "c", cents: 5 } };
  return [
    logged("run.started", {
      directorRef: "order",
      trigger: { type: "manual", payload: null },
    }),
    resolved(1),
    logged("payments:charged", charged),
    resolved(2),
    logged("payments:charged", charged),
  ];
}

// Which versions a reader folds, the version each event reaches a reducer
// with, and the hash a run is under are in modules/read.jsonl and
// reads/fold.jsonl.

test("the `module-version` refusal names the module and both versions, and what to write when the run's is older [module-version.refused.message]", () => {
  const events = migrated().slice(0, 3);
  const order = director("order", "h2", { modules: [paymentsV2] });
  const state = moduleFold([paymentsV2]).fold(events);
  expect(moduleRefusal(order, {}, state)).toEqual({
    code: "module-version",
    message:
      'director "order" carries payments@2, which reads 2, and the run was written under payments@1; add reads: [1] to payments',
  });
  const reading = director("order", "h2", { modules: [readsV1] });
  const read = moduleFold([readsV1]).fold(events);
  expect(moduleRefusal(reading, {}, read)).toBeUndefined();
});

const define = (version: number, reads: number[]) => () =>
  defineModule({ name: "payments", version, reads });

test("`defineModule` gives a module `version` 1 unless given one, and throws for a `version` that is not a positive integer [module.define.version]", () => {
  expect(paymentsV1.version).toBe(1);
  expect(paymentsV2.version).toBe(2);
  for (const version of [0, -1, 1.5]) {
    expect(define(version, [])).toThrow(
      `defineModule payments: version must be a positive integer, got ${String(version)}`,
    );
  }
});

test("`reads` lists the older versions a module's reducer folds, each a positive integer below `version`, or `defineModule` throws, and the module's schema says what it reads [module.define.reads]", () => {
  expect(define(2, [2])).toThrow(
    "defineModule payments: reads lists the older versions it folds, each a positive integer below 2, got 2",
  );
  expect(define(2, [0])).toThrow("got 0");
  expect(moduleSchema(readsV1).reads).toEqual([1]);
  expect(moduleSchema(paymentsV1).reads).toBeUndefined();
});
