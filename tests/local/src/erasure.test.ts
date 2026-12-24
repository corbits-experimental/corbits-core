// The local node's rows of erasure/cases.jsonl (rules `erase.*`): an
// erasure follows no edge between runs, since every hand-off is a copy,
// and a run's lineage, its children and forks, carries its `run.root`.

import { expect, test } from "bun:test";
import { defineModule, memory } from "@corbits-experimental/core";
import { plan } from "@corbits-experimental/core/plan";
import { testRuntime } from "@corbits-experimental/core/testing";
import {
  match,
  readVectors,
} from "@corbits-experimental/core-protocol/conformance";
import { type } from "arktype";

interface Given {
  readonly node: "hub" | "local";
  readonly erase?: "parent" | "child";
  readonly list?: "run.root";
}

// Of five digits: no part of a run's or an event's UUID is as long, so none is
// taken for it.
const SECRET = 49_217;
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

const charging = plan({ name: "charging" }, (p) => {
  p.call("charge", payments.ops.charge, { amount: SECRET });
});
const parent = plan({ name: "parent" }, (p) => {
  p.run("a", charging, null);
});

const adapters = {
  payments: payments.adapter({
    charge: ({ amount }) => ({ ok: true, output: { amount } }),
  }),
};

async function judged(given: Given): Promise<unknown> {
  const stores = memory();
  await using app = testRuntime({
    now: "2026-12-01T09:00:00Z",
    stores,
    adapters,
    spill: { over: 0 },
    // For the fork: a run that has ended is no longer known by its start.
    uses: [parent],
  });
  const done = await app.operator.run(parent, { input: {} });
  const [child = ""] = Object.keys(
    (await app.operator.state(done.runId)).children,
  );
  const roles: Record<string, string> = {
    [done.runId]: "parent",
    [child]: "child",
  };
  // The digits standing alone, not inside the hex of a salted blob name or
  // a hash, where they turn up by chance.
  const holds = async (runId: string) =>
    STANDING_ALONE.test(JSON.stringify(await app.operator.events(runId)));
  if (given.erase !== undefined) {
    const [erased, kept] =
      given.erase === "parent" ? [done.runId, child] : [child, done.runId];
    await app.operator.erase(erased);
    return {
      absent: (await holds(erased)) ? [] : [roles[erased]],
      whole: (await holds(kept)) ? [roles[kept]] : [],
    };
  }
  // Cut before the child is spawned, so the fork spawns its own.
  const fork = await app.operator.fork(done.runId, { through: 1 });
  await app.operator.run(fork);
  const [forkChild = ""] = Object.keys(
    (await app.operator.state(fork)).children,
  );
  Object.assign(roles, { [fork]: "fork", [forkChild]: "fork's child" });
  const { runIds } = await stores.logStore.listRuns({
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
