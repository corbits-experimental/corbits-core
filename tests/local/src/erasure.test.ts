// The local node's rows of erasure/cases.jsonl (rules `erase.*`): an
// erasure follows no edge between runs, since every hand-off is a copy,
// and a run's lineage, its children and forks, carries its `run.root`.

import { expect, test } from "bun:test";
import {
  createLocalRuntime,
  virtualTime,
} from "@corbits-experimental/core-local";
import {
  createBlobsMemory,
  defineModule,
} from "@corbits-experimental/core-protocol";
import {
  match,
  readVectors,
} from "@corbits-experimental/core-protocol/conformance";
import { call, defineWorkflow, literal, run } from "@corbits-experimental/core";
import { type } from "arktype";
import { memoryStores } from "./support.ts";

interface Given {
  readonly node: "hub" | "local";
  readonly erase?: "parent" | "child";
  readonly list?: "run.root";
}

const SECRET = 4921;
const STANDING_ALONE = new RegExp(
  `(?<![0-9a-f])${String(SECRET)}(?![0-9a-f])`,
  "u",
);

const payments = defineModule({
  name: "payments",
  ops: {
    charge: {
      input: type({ amount: "number" }),
      output: type({ amount: "number" }),
    },
  },
});

const charging = defineWorkflow({
  id: "charging",
  steps: {
    charge: call(payments.ops.charge, { input: literal({ amount: SECRET }) }),
  },
});
const parent = defineWorkflow({ id: "parent", steps: { a: run(charging) } });

async function judged(given: Given): Promise<unknown> {
  const ports = {
    ...memoryStores(),
    blobs: createBlobsMemory(),
    payments: payments.adapter({
      charge: ({ amount }) => ({ ok: true, output: { amount } }),
    }),
  };
  await using runtime = createLocalRuntime({
    ...virtualTime("2026-12-01T09:00:00Z"),
    ports,
    spill: { over: 0 },
  });
  const done = await runtime.run(parent, { input: {} });
  const [child = ""] = Object.keys((await runtime.state(done.runId)).children);
  const roles: Record<string, string> = {
    [done.runId]: "parent",
    [child]: "child",
  };
  // The digits standing alone, not inside the hex of a salted blob name or
  // a hash, where they turn up by chance.
  const holds = async (runId: string) =>
    STANDING_ALONE.test(JSON.stringify(await runtime.events(runId)));
  if (given.erase !== undefined) {
    const [erased, kept] =
      given.erase === "parent" ? [done.runId, child] : [child, done.runId];
    await runtime.erase(erased);
    return {
      absent: (await holds(erased)) ? [] : [roles[erased]],
      whole: (await holds(kept)) ? [roles[kept]] : [],
    };
  }
  // Cut before the child is spawned, so the fork spawns its own.
  const fork = await runtime.fork(done.runId, { through: 1 });
  await runtime.run(fork);
  const [forkChild = ""] = Object.keys((await runtime.state(fork)).children);
  Object.assign(roles, { [fork]: "fork", [forkChild]: "fork's child" });
  const { runIds } = await ports.logStore.listRuns({
    limit: 10,
    labels: { "run.root": done.runId },
  });
  const order = ["parent", "child", "fork", "fork's child"];
  return {
    runs: order.filter((role) => runIds.some((id) => roles[id] === role)),
  };
}

for (const row of readVectors<Given, unknown>("erasure/cases.jsonl")) {
  if (row.given.node !== "local") continue;
  test(row.name, async () => {
    expect(
      match(row.answer, await judged(row.given), { matching: "exact" }),
    ).toBeUndefined();
  });
}
