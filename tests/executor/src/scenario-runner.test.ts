import { expect, test } from "bun:test";
import { createExecutor } from "@corbits-experimental/core-executor";
import type {
  ExecutorFactory,
  ExecutorOptions,
} from "@corbits-experimental/core-protocol";
import {
  executorScenarios,
  runScenario,
  type Scenario,
  type Stores,
} from "@corbits-experimental/core-protocol/conformance";
import { memoryStores } from "./harness.ts";

// The reference scenario runner given
// scenarios broken on purpose, and what it reports of each.

function scenario(id: string): Scenario {
  const found = executorScenarios.find((s) => s.id === id);
  if (found === undefined) throw new Error(`no scenario ${id}`);
  return found;
}

// One call of `tools.run` for `i1`, then `complete`.
const base = scenario("invalid-output");
const [started, outcome] = base.director.decisions;
if (started === undefined || outcome === undefined) throw new Error("base");
const [start] = base.log;
if (start === undefined) throw new Error("base");

// What the runner says of `given`: "passes", or the message it fails with.
function verdict(
  given: Scenario,
  make: ExecutorFactory = createExecutor,
  stores: Stores = memoryStores(),
): Promise<string> {
  const fixture = { stores: () => Promise.resolve(stores) };
  return runScenario(given, make, fixture).then(
    () => "passes",
    (error: unknown) => (error as Error).message,
  );
}

const decisions = (list: Scenario["director"]["decisions"]): Scenario => ({
  ...base,
  director: { ...base.director, decisions: list },
});

// The reference executor, with the options each one is made with kept.
function recorded(): { make: ExecutorFactory; options: ExecutorOptions[] } {
  const options: ExecutorOptions[] = [];
  const make: ExecutorFactory = (given) => {
    options.push(given);
    return createExecutor(given);
  };
  return { make, options };
}

test.each([
  ["does not parse", [{ ...start, kind: "nope" }], /^start seq 1: /u],
  ["is no legal transition", [start, { ...start, seq: 2 }], /^start seq 2: /u],
])(
  "runScenario throws `start seq <n>: ...` and makes no executor for a scenario whose starting entry %s [scenario.start.broken]",
  async (_, log, message) => {
    const { make, options } = recorded();
    expect(await verdict({ ...base, log }, make)).toMatch(message);
    expect(options).toEqual([]);
  },
);

test("runScenario throws `start seq <n>: <the refusal>` and makes no executor when the log store refuses a starting append, here `SequenceConflict` from a store whose run is already longer [scenario.start.refused]", async () => {
  const stores = memoryStores();
  const { make, options } = recorded();
  expect(await verdict(base, createExecutor, stores)).toBe("passes");
  const longer = scenario("ended-and-settled");
  expect(await verdict(longer, make, stores)).toBe(
    "start seq 2: SequenceConflict [scenario.start.refused]",
  );
  expect(options).toEqual([]);
});

test("runScenario makes an executor with the log store, the inbox, the lease and the driven ports only: no `blobs`, no `crypto`, no module adapter [scenario.executor.no-adapters]", async () => {
  const { make, options } = recorded();
  expect(await verdict(base, make)).toBe("passes");
  expect(options.map((o) => Object.keys(o.ports).toSorted())).toEqual([
    [
      "access",
      "inbox",
      "inference",
      "isolation",
      "lease",
      "logStore",
      "messaging",
      "secrets",
      "tools",
    ],
  ]);
});

test("runScenario gives each executor an `ids` whose n-th call answers `<name>-<n>`, counting from 1 for each executor [scenario.executor.ids]", async () => {
  const minted: string[] = [];
  const make: ExecutorFactory = (given) => {
    minted.push(given.ids?.() ?? "", given.ids?.() ?? "");
    return createExecutor(given);
  };
  const two = scenario("second-executor-fenced");
  expect(await verdict(two, make)).toBe("passes");
  expect(minted).toEqual(["a-1", "a-2", "b-1", "b-2"]);
});

test("runScenario makes an executor with the scenario's `leaseTtlMs`, or 60000 when the scenario names none [scenario.executor.lease-ttl]", async () => {
  const { make, options } = recorded();
  const short = scenario("renewal-refused");
  expect(short.leaseTtlMs).toBe(40);
  expect(base.leaseTtlMs).toBeUndefined();
  expect(await verdict(short, make)).toBe("passes");
  expect(await verdict(base, make)).toBe("passes");
  expect(options.map((o) => o.leaseTtlMs)).toEqual([40, 60_000]);
});

test.each([
  ["cause", { ...started, cause: { type: "input" } }],
  ["state", { ...started, state: { status: "nope" } }],
])(
  "runScenario records the one problem `decide 1: %s <what decide was given>` for a decision whose pattern does not match, and `decide` still returns the decision's commands, so the log is the expected one [scenario.decision.mismatch]",
  async (what, first) => {
    const said = await verdict(decisions([first, outcome]));
    expect(
      said.startsWith(`scenario invalid-output: decide 1: ${what} {`),
    ).toBe(true);
    expect(said).not.toMatch(/; (run|event|call) \d/u);
  },
);

test("runScenario records `decide <n> is not scripted: <cause>` for a `decide` call past the last decision, which returns no command, so the run appends nothing more [scenario.decision.past-last]", async () => {
  const said = await verdict(decisions([started]));
  expect(said).toContain(
    'scenario invalid-output: decide 2 is not scripted: {"type":"outcome"',
  );
  expect(said).toMatch(/; log is not a list of 4: expected \[.*\]$/u);
});

test("runScenario fails a scenario with `<n> decisions never asked for` when a decision is never taken by the end, though the results and the log are the expected ones [scenario.decision.never-taken][scenario.compare.problems]", async () => {
  const extra = { cause: { type: "input" }, commands: [] };
  expect(await verdict(decisions([started, outcome, extra]))).toBe(
    "scenario invalid-output: 1 decisions never asked for [scenario.decision.never-taken]",
  );
});

test.each([
  ["of an intent `calls` does not name", {}],
  ["past the last answer its intent's list holds", { i1: [] }],
])(
  "runScenario records `<executor> called <port>.<op> for <intentId>, unscripted` for a call %s, and the call answers only once aborted, here by the stop at the end [scenario.call.unscripted]",
  async (_, calls) => {
    const expected = [{ intentId: "i1", aborted: false }];
    const said = await verdict({
      ...base,
      calls,
      expect: { ...base.expect, calls: expected },
    });
    expect(said).toContain(
      "scenario invalid-output: a called tools.run for i1, unscripted [scenario.call.unscripted]; ",
    );
    expect(said).toMatch(
      /; calls is not that set: expected .*, answered \[\{.*"intentId":"i1",.*"aborted":true\}\]$/u,
    );
  },
);

test("runScenario runs a scenario on its own lease, not the fixture's: a scenario passes on a fixture whose lease another holder holds [scenario.lease.runners]", async () => {
  const stores = memoryStores();
  const held = await stores.lease.acquire({
    runId: "run-1",
    executorId: "other",
    ttlMs: 60_000,
  });
  expect(held.ok).toBe(true);
  expect(await verdict(base, createExecutor, stores)).toBe("passes");
});

test("runScenario compares `expect.calls` as a set: the expected calls in another order pass, but one call fewer, or one whose named field differs, fails [scenario.calls.set][scenario.compare.calls][scenario.row.compare]", async () => {
  const two = scenario("completion-order");
  const calls = two.expect.calls ?? [];
  expect(calls.length).toBe(2);
  const given = (list: typeof calls): Scenario => ({
    ...two,
    expect: { ...two.expect, calls: list },
  });
  expect(await verdict(given(calls.toReversed()))).toBe("passes");
  expect(await verdict(given(calls.slice(1)))).toMatch(
    /^scenario completion-order: calls is not that set: /u,
  );
  const [first, second] = calls;
  if (first === undefined || second === undefined) throw new Error("calls");
  expect(await verdict(given([{ ...first, input: {} }, second]))).toMatch(
    /^scenario completion-order: calls is not that set: /u,
  );
});

test("runScenario takes an expected key whose value is absent as a key not there: `cause: undefined` on an expected entry matches an appended event with no `causationId` [scenario.compare.absent-key]", async () => {
  const absent: object = { cause: undefined };
  const log = base.expect.log.map((entry) =>
    "cause" in entry ? entry : { ...entry, ...absent },
  );
  expect(log.filter((entry) => entry.cause === undefined).length).toBe(1);
  expect(await verdict({ ...base, expect: { ...base.expect, log } })).toBe(
    "passes",
  );
});
