// Child runs on a local runtime: ids that cannot collide, and a node that
// refuses to take a run of another parent for a child.

import { expect, test } from "bun:test";
import {
  createLocalRuntime,
  virtualTime,
} from "@corbits-experimental/core-local";
import {
  bytes,
  createBlobsMemory,
  defineModule,
} from "@corbits-experimental/core-protocol";
import {
  call,
  defineWorkflow,
  from,
  literal,
  run,
} from "@corbits-experimental/core";
import { type } from "arktype";

const payments = defineModule({
  name: "payments",
  ops: {
    charge: {
      input: type({ amount: "number" }),
      output: type({ amount: "number" }),
    },
  },
});

const charging = (id: string, amount: number) =>
  defineWorkflow({
    id,
    steps: {
      charge: call(payments.ops.charge, { input: literal({ amount }) }),
    },
  });

const ports = {
  payments: payments.adapter({
    charge: ({ amount }) => ({ ok: true, output: { amount } }),
  }),
};

test("a grandchild and a sibling whose step id spells the grandchild's path are two runs", async () => {
  const inner = defineWorkflow({
    id: "inner",
    steps: { b: run(charging("leaf-a", 10)) },
  });
  const parent = defineWorkflow({
    id: "parent",
    steps: {
      a: run(inner),
      a_1_b: run(charging("leaf-b", 20)),
    },
  });
  await using runtime = createLocalRuntime({
    ...virtualTime("2026-12-01T09:00:00Z"),
    ports,
  });
  const done = await runtime.run(parent, { input: {}, runId: "runN" });
  expect(done.status).toBe("completed");
  const children = Object.keys((await runtime.state(done.runId)).children);
  expect(new Set(children).size).toBe(2);
});

test("a child whose id another run already holds fails the node loudly", async () => {
  const leaf = charging("leaf", 1);
  const parent = defineWorkflow({
    id: "parent",
    steps: { a: run(leaf) },
  });
  await using runtime = createLocalRuntime({
    ...virtualTime("2026-12-01T09:00:00Z"),
    ports,
  });
  // A root run under the id the parent's child will take.
  await runtime.start(leaf, { input: {}, runId: "p-a-1" });
  const runId = await runtime.start(parent, { input: {}, runId: "p" });
  await expect(runtime.run(runId)).rejects.toThrow(
    "child run p-a-1 of p exists under another parent or director",
  );
});

test("a child's input that names bytes carries them with it: before the child starts the node copies each blob into the child's run, salted anew, and the input the child is handed names the copy [blob.hand-off.bytes][blob.hand-off.names-copy][blob.one-run.copy]", async () => {
  const parent = defineWorkflow({
    id: "parent",
    steps: { a: run(charging("leaf", 1), { input: from("input") }) },
  });
  const blobs = createBlobsMemory();
  await using runtime = createLocalRuntime({
    ...virtualTime("2026-12-01T09:00:00Z"),
    ports: { ...ports, blobs },
  });
  const image = bytes(new TextEncoder().encode("a picture"), "image/png");
  const done = await runtime.run(parent, { input: { image } });
  expect(done.status).toBe("completed");
  const [child = ""] = Object.keys((await runtime.state(done.runId)).children);
  const started = async (runId: string) => {
    const [first] = await runtime.events(runId, { stored: true });
    return { first, names: (first?.blobs ?? []).map((entry) => entry.blob) };
  };
  const [sent = ""] = (await started(done.runId)).names;
  const handed = await started(child);
  const [copy = ""] = handed.names;
  expect(handed.names).toHaveLength(1);
  expect(copy).not.toBe(sent);
  const ids = [copy, sent];
  expect(await blobs.stat({ runId: child, ids })).toEqual([9, undefined]);
  expect(JSON.stringify(handed.first?.data)).toContain(copy);
  expect(JSON.stringify(handed.first?.data)).not.toContain(sent);
});
