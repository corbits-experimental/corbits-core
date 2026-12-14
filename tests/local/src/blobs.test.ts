// A run's large payloads on a local runtime: they leave the log for the
// blob store, its own in memory unless given one, and read back whole; an
// erased run keeps its log, and a signed one still verifies.

import { expect, test } from "bun:test";
import { createIntegritySha256 } from "@corbits-experimental/core-adapter-integrity-sha256";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import {
  callTool,
  createLocalRuntime,
  defineTool,
} from "@corbits-experimental/core-local";
import {
  defineModule,
  readRun,
  SPILL_OVER_BYTES,
  verifyLog,
  type Director,
  type Event,
  createBlobsMemory,
} from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";
import { type } from "arktype";
import { refusal } from "./support.ts";

const big = (bytes: number): string => "x".repeat(bytes);

const dump = (bytes: number) =>
  defineTool({
    name: "dump",
    description: "Returns a long text.",
    input: type({}),
    handler: () => big(bytes),
  });

const agent = (bytes = 20_000) =>
  defineAgent({ id: "reader", systemPrompt: "Read.", tools: [dump(bytes)] });

const outcomeOf = (events: readonly Event[]) =>
  events.find((e) => e.kind === "outcome.tools.run");

const size = (event: unknown): number => JSON.stringify(event).length;

test("a node given no blob store (`ports.blobs`) keeps one in memory (`createBlobsMemory()`): a tool's large result leaves the log for it and reads back whole [blob.store.every-node]", async () => {
  await using runtime = createLocalRuntime({
    script: [callTool("dump"), "Done."],
  });
  const { runId, status } = await runtime.run(agent(), { input: "Go." });
  expect(status).toBe("completed");
  const stored = await runtime.events(runId, { stored: true });
  const filled = await runtime.events(runId);
  expect(stored.every((e) => size(e) < SPILL_OVER_BYTES)).toBe(true);
  expect(outcomeOf(stored)?.blobs?.map((b) => b.path)).toEqual([
    "/result/output/result/content",
  ]);
  expect(JSON.stringify(outcomeOf(filled))).toContain(big(20_000));
});

test("a run whose payloads all stay in their events names no blob: its log is as it was [blob.spill.under-stays]", async () => {
  await using runtime = createLocalRuntime({
    script: [callTool("dump"), "Done."],
  });
  const { runId } = await runtime.run(agent(10), { input: "Go." });
  const stored = await runtime.events(runId, { stored: true });
  expect(stored.some((e) => e.blobs !== undefined)).toBe(false);
  expect(stored).toEqual(await runtime.events(runId));
});

test("with a blob store, a start too large for what stays in its event is refused without asking for one [value.too-large.append]", async () => {
  await using runtime = createLocalRuntime({ script: ["Hi."] });
  const started = await refusal(
    runtime.start(agent(), { input: "Go.", principal: big(300_000) }),
  );
  expect(started.failure.code).toBe("too-large");
  expect(started.message).toContain(
    "even with its payloads in the node's blob store",
  );
});

test("given a blob store, a start whose input is over 262144 bytes is spilled and the executor reads the run filled: the model is shown the input [executor.blobs.filled][blob.spill.over]", async () => {
  await using runtime = createLocalRuntime({
    ports: { logStore: createLogStoreMemory(), blobs: createBlobsMemory() },
    script: ["Read it."],
  });
  const { runId, status } = await runtime.run(agent(), { input: big(300_000) });
  expect(status).toBe("completed");
  const stored = await runtime.events(runId, { stored: true });
  expect(stored.every((e) => size(e) < SPILL_OVER_BYTES)).toBe(true);
  const turn = (await runtime.events(runId)).find(
    (e) => e.kind === "turn.appended",
  );
  expect(JSON.stringify(turn)).toContain(big(300_000));
});

test("an input sent over 262144 bytes is spilled by the node and filled by the executor that takes it [log.append.bounded.blobs][input.push.spills-first][executor.blobs.filled][blob.spill.over]", async () => {
  // No tools to list: the message is pulled with the run's first cause.
  const plain = defineAgent({ id: "plain", systemPrompt: "Read." });
  await using runtime = createLocalRuntime({ script: ["One.", "Two."] });
  const runId = await runtime.start(plain, { input: "Go." });
  await runtime.send(runId, big(300_000));
  expect((await runtime.run(runId)).status).toBe("completed");
  const stored = await runtime.events(runId, { stored: true });
  expect(stored.every((e) => size(e) < SPILL_OVER_BYTES)).toBe(true);
  const message = (await runtime.events(runId)).find(
    (e) => e.kind === "input.message",
  );
  expect(JSON.stringify(message)).toContain(big(300_000));
});

test("the chain covers a log as stored, each blob's name and not its value: a signed log `eraseRun` erased keeps every event as it was and still verifies, though it reads with its values absent [erase.run.keeps-log][blob.entry.chain]", async () => {
  const integrity = createIntegritySha256();
  const schemes = [integrity];
  await using runtime = createLocalRuntime({
    integrity,
    spill: { over: 0 },
    script: ["A secret."],
  });
  const { runId } = await runtime.run(agent(), { input: "Tell me." });
  const before = await runtime.events(runId, { stored: true });
  expect((await verifyLog(before, { schemes })).ok).toBe(true);
  const filled = await runtime.events(runId);
  expect(await verifyLog(filled, { schemes })).toMatchObject({
    ok: false,
    reason: expect.stringContaining("verify a log as stored"),
  });

  await runtime.erase(runId);
  const after = await runtime.events(runId, { stored: true });
  expect(after.slice(0, -1)).toEqual([...before]);
  expect(after.at(-1)?.kind).toBe("values.erased");
  expect((await verifyLog(after, { schemes })).ok).toBe(true);
  const read = readRun(await runtime.events(runId));
  expect(read.ok && read.absent.length > 0).toBe(true);
  expect(JSON.stringify(await runtime.events(runId))).not.toContain("secret");
});

// The total of the amounts charged, folded only from intents whose input
// the reader holds.
const payments = defineModule({
  name: "payments",
  ops: {
    charge: {
      input: type({ amount: "number", memo: "string" }),
      output: type({ chargeId: "string" }),
    },
  },
  state: {
    init: () => ({ total: 0 }),
    reduce: (state, event) =>
      event.class === "intent"
        ? { total: state.total + event.input.amount }
        : state,
  },
});

const order: Director = {
  ref: "order",
  hash: "order-v1",
  modules: [payments],
  decide(_state, cause) {
    if (cause.type === "started")
      return [payments.ops.charge.issue({ amount: 5, memo: "m" }, "c-1")];
    return [{ type: "complete", output: { ref: "text:done" } }];
  },
};

test("a module whose event's value is absent folds none of it, and the read says so [reading.absent.not-folded][reading.through][reader.blobs.absent-module]", async () => {
  await using runtime = createLocalRuntime({
    spill: { over: 0 },
    ports: {
      payments: payments.adapter({
        charge: () => ({ ok: true, output: { chargeId: "ch" } }),
      }),
    },
  });
  const done = await runtime.run(order);
  expect(payments.read(done.state)).toEqual({ total: 5 });
  await runtime.erase(done.runId);
  const read = readRun(await runtime.events(done.runId), {
    modules: [payments],
  });
  if (!read.ok) throw new Error(read.error.message);
  expect(payments.read(read.state)).toEqual({ total: 0 });
  expect(read.absent.map((a) => a.kind)).toContain("intent.payments:charge");
});

test("the `values-inline` refusal of `eraseRun` counts the values kept in events, names the first and the node's spill threshold, and says to delete the run or spill every value (`spill: { over: 0 }`) [erase.run.inline-message]", async () => {
  const plain = defineAgent({ id: "plain", systemPrompt: "Read." });
  await using runtime = createLocalRuntime({ script: ["Hi."] });
  const { runId } = await runtime.run(plain, { input: "Go." });
  const refused = await refusal(runtime.erase(runId));
  expect(refused.failure.code).toBe("values-inline");
  // The trigger, two turns, the model's answer and the run's output.
  expect(refused.message).toBe(
    `run ${runId} holds 5 values in its events, which are never changed, the first at seq 1 /trigger/payload: this node keeps values of up to 16384 bytes in their events; delete the run instead, or run the node with spill: { over: 0 } so every value of a run is erasable`,
  );
});
