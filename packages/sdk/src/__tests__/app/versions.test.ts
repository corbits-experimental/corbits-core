// A run goes on in the version it began with.
import { expect, test } from "bun:test";
import {
  defineModule,
  isFailed,
  memory,
  runtime,
  type,
  workflow,
  type Workflow,
} from "../../index.ts";
import { load } from "../../stored.ts";
import { add, ask, bank, code, paid } from "./pieces.ts";

const till = defineModule({
  name: "till",
  ops: { open: { input: type({}), output: type({}) } },
});
/** The failure a promise ends in; what it ends in otherwise fails the test. */
const failure = async (p: Promise<unknown>): Promise<unknown> => {
  try {
    return { gave: await p };
  } catch (error) {
    return isFailed(error) ? error.toJSON() : error;
  }
};

const kid = (v: string) =>
  workflow({
    name: "kid",
    version: v,
    *run(flow) {
      yield* flow.now();
      return `kid ${v}`;
    },
  });
const top = (v: string, previous: readonly Workflow[] = []) => {
  const child = kid(v);
  return workflow({
    name: "top",
    version: v,
    uses: [child],
    previous,
    *run(flow) {
      yield* flow.approve("go");
      return yield* flow.child(child, null);
    },
  });
};

test("previous keeps a run in its version, and its children in theirs", async () => {
  const stores = memory();
  const v1 = top("1");
  const first = runtime({ stores });
  const { id } = await first.start(v1);
  await first.open(v1, id).gate("go");
  await first[Symbol.asyncDispose]();
  const v2 = top("2", [v1]);
  await using next = runtime({ stores, uses: [v2] });
  await (await next.open(id).gate("go")).approve();
  expect(await next.open(id).output()).toBe("kid 1");
  const fresh = await next.start(v2);
  await (await fresh.gate("go")).approve();
  expect(await fresh.output()).toBe("kid 2");
});

test("what an earlier version gave has that version's type", async () => {
  const v1 = workflow({
    name: "v",
    version: "1",
    *run(flow) {
      yield* flow.approve("go");
      return { a: 1 };
    },
  });
  const v2 = workflow({
    name: "v",
    version: "2",
    previous: [v1],
    *run(flow) {
      yield* flow.now();
      return { b: 2 };
    },
  });
  await using app = runtime({ uses: [v2] });
  const run = app.open(v2, await app.operator.start(v1));
  await (await run.gate("go")).approve();
  const got: { a: number } | { b: number } = await run.output();
  expect(got).toEqual({ a: 1 });
});

const stored = (steps: object): Workflow<unknown> =>
  load({ id: "w", steps }, { uses: [bank, add] });
test("a document edited under a waiting run: the run keeps the one it began with", async () => {
  await using app = runtime();
  const run = await app.start(stored({ m: { receive: "bank:paid" } }), null);
  await run.settled();
  const edited = { m: { tool: "add", input: { literal: { n: 1 } } } };
  await (await app.start(stored(edited), null)).output();
  const { kind } = await run.push(paid("a"));
  expect(kind).toBe("input.bank:paid");
  expect(await run.output()).toEqual({ m: { of: "a" } });
});

test("a run whose version nobody here holds is taken by the one that is current, or says so", async () => {
  const stores = memory();
  const first = runtime({ stores });
  const { id } = await first.start(top("1"));
  await first.open(id).settled();
  await first[Symbol.asyncDispose]();
  const heard: string[] = [];
  const onWarning = (m: string): void => void heard.push(m);
  await using none = runtime({ stores });
  expect(await code(none.open(id).output())).toBe("unresolved");
  await using next = runtime({ stores, uses: [top("2")], onWarning });
  await (await next.open(id).gate("go")).approve();
  expect(await next.open(id).output()).toBe("kid 2");
  expect(heard).toHaveLength(1);
  expect(heard[0]).toContain("goes on in version 2");
  expect(heard[0]).toContain("previous");
});

const asker = (v: string) =>
  workflow({
    name: "asker",
    version: v,
    *run(flow) {
      yield* flow.approve("go");
      return v;
    },
  });
const parent = (v: string) => {
  const child = asker(v);
  return workflow({
    name: "parent",
    version: v,
    uses: [child],
    *run(flow) {
      return yield* flow.child(child, null);
    },
  });
};
test("a child whose version is not here is refused by its version, and nothing is written to it", async () => {
  const stores = memory();
  const kidId = await (async () => {
    await using app = runtime({ stores });
    return (await (await app.start(parent("1"))).gate("go")).runId;
  })();
  await using app = runtime({ stores });
  await (await app.start(parent("2"))).gate("go");
  const child = app.open(kidId);
  const { length } = await child.log();
  const { hash = "" } = asker("1");
  expect(await failure(child.settled())).toEqual({
    code: "unresolved",
    message: `run ${kidId} is under asker at ${hash}, which this runtime does not hold: give that version in previous`,
  });
  expect(await child.log()).toHaveLength(length);
});

test("an earlier version whose module nobody serves is refused as the runtime is made and as a run is started", async () => {
  const old = workflow({
    name: "pays",
    version: "1",
    uses: [till],
    *run(flow) {
      yield* flow.call(till.ops.open, {});
    },
  });
  const now = workflow({
    name: "pays",
    version: "2",
    previous: [old],
    *run(flow) {
      yield* flow.now();
      return 2;
    },
  });
  const unserved = {
    code: "unserved-module",
    message: 'director "pays" uses till@1, and no "till" adapter was given',
  };
  const made = (async () => {
    await Promise.resolve();
    return runtime({ uses: [now] });
  })();
  expect(await failure(made)).toEqual(unserved);
  await using bare = runtime();
  expect(await failure(bare.start(now))).toEqual(unserved);
  const adapters = {
    till: till.adapter({ open: () => ({ ok: true, output: {} }) }),
  };
  await using app = runtime({ uses: [now], adapters });
  expect(await (await app.start(now)).output()).toBe(2);
});

const revision = (first: string, says: string) => ({
  id: "stored",
  steps: {
    [first]: { compute: "one" },
    ask: { tool: "ask", input: { literal: { q: "?" } }, after: [first] },
    say: { compute: says, after: ["ask"] },
  },
  output: { from: "steps.say.output" },
});
const kept = { uses: [ask], functions: { one: () => "one", two: () => "two" } };
const earlier = load(revision("look", "one"), kept);
const later = (takesOver?: readonly string[]) =>
  load(revision("check", "two"), { ...kept, ...(takesOver && { takesOver }) });
// A run of `earlier` that waits for an answer gets it under `next`, and ends so where it is parked.
const endIn = async (
  next: ReturnType<typeof later>,
  ends: "approve" | "deny" = "approve",
) => {
  const stores = memory();
  const id = await (async () => {
    await using app = runtime({ stores });
    const run = await app.start(earlier, "x");
    await run.gate("ask");
    return run.id;
  })();
  const heard: string[] = [];
  const onWarning = (m: string): void => void heard.push(m);
  await using app = runtime({ stores, uses: [next], onWarning });
  const run = app.open(id);
  await (await run.gate("ask")).answer("yes");
  const { status, gates, output } = await run.settled();
  const asks = gates.map((gate) => gate.type);
  const reason = gates[0]?.reason ?? "";
  if (ends === "deny") await gates[0]!.deny("not now");
  else await gates[0]?.approve();
  const { error, output: gave } = await run.settled();
  return { status, output, asks, heard, reason, last: error?.message ?? gave };
};
test("a stored workflow that takes over an earlier version goes on with its runs, and asks and warns nobody", async () => {
  const taking = later([earlier.hash!]);
  expect(await endIn(taking)).toEqual({
    status: "completed",
    output: "two",
    asks: [],
    heard: [],
    reason: "",
    last: "two",
  });
  expect(taking.hash).toBe(later().hash!);
});

test("a stored workflow that does not fit a run asks a person, and says what a yes and a no do", async () => {
  const asked = await endIn(later());
  expect(asked).toMatchObject({ status: "waiting", asks: ["changed"] });
  expect(asked.heard[0]).toContain("put the version it began in into previous");
  expect(asked.heard.at(-1)).toContain(asked.reason);
  expect(asked.reason).toContain("no longer has: look.");
  expect(asked.reason).toContain("Approved, the run goes on in this version");
  expect(asked.last).toBe("two");
  const denied = await endIn(later(), "deny");
  expect(denied.reason).toContain("Denied, the run fails, and nothing");
  expect(denied.last).toBe("not now");
});
