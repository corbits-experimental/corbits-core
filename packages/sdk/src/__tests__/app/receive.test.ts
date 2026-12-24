// `flow.receive` with `where`: each waiter takes its own, and leaves the rest.
import { expect, test } from "bun:test";
import { memory, runtime, workflow } from "../../index.ts";
import { testRuntime } from "../../testing.ts";
import { bank, code, paid } from "./pieces.ts";

test("two waiters take their own, whatever the order", async () => {
  const both = workflow({
    name: "both",
    version: "1",
    uses: [bank],
    *run(flow) {
      const wait = (of: string) =>
        flow.receive(bank.inputs.paid, { where: (p) => p.of === of });
      const two = yield* flow.all({ a: wait("a"), b: wait("b") });
      const late = yield* flow.receive(bank.inputs.paid);
      return { ...two, late };
    },
  });
  const gave = async (order: string): Promise<unknown> => {
    await using app = testRuntime();
    const run = await app.start(both);
    await Promise.all([...order].map((of) => run.push(paid(of))));
    return run.output();
  };
  const all = await Promise.all(
    ["abx", "bax", "xba", "bxa"].map((order) => gave(order)),
  );
  const wanted = { a: { of: "a" }, b: { of: "b" }, late: { of: "x" } };
  expect(all).toEqual([wanted, wanted, wanted, wanted]);
});

const mine = workflow({
  name: "one",
  version: "1",
  uses: [bank],
  *run(flow) {
    return yield* flow.receive(bank.inputs.paid, {
      where: (p) => p.of === "me",
      timeout: "10m",
    });
  },
});
test("one deadline for the whole wait", async () => {
  await using app = testRuntime();
  const run = await app.start(mine);
  await run.push(paid("x"));
  await app.pass("6m");
  await run.push(paid("y"));
  await app.pass("6m");
  expect(await code(run.output())).toBe("timeout");
});

test("a restart in the middle of the wait", async () => {
  const stores = memory();
  const first = runtime({ stores });
  const run = await first.start(mine);
  await run.push(paid("x"));
  await first[Symbol.asyncDispose]();
  await using next = runtime({ stores, uses: [mine] });
  await next.open(run.id).push(paid("me"));
  expect(await next.open(run.id).output()).toEqual({ of: "me" });
});

test("a waiter that was let go leaves what comes to the other", async () => {
  const w = workflow({
    name: "w",
    version: "1",
    uses: [bank],
    *run(flow) {
      const won = yield* flow.race({
        a: flow.receive(bank.inputs.paid, { where: (p) => p.of === "a" }),
        time: flow.sleep("1m"),
      });
      const then = yield* flow.receive(bank.inputs.paid);
      return [won.winner, then.of];
    },
  });
  await using app = testRuntime();
  const run = await app.start(w);
  await app.pass("2m");
  await run.push(paid("b"));
  expect(await run.output()).toEqual(["time", "b"]);
});
