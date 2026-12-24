// A run's large payloads on a local runtime: they leave the log for the
// blob store, its own in memory unless given one, and read back whole; an
// erased run keeps its log, and a signed one still verifies.

import { expect, test } from "bun:test";
import { createIntegritySha256 } from "@corbits-experimental/core-adapter-integrity-sha256";
import { agent, defineModule, memory, tool } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";
import {
  readRun,
  SPILL_OVER_BYTES,
  verifyLog,
  type Director,
  type Event,
} from "@corbits-experimental/core-protocol";
import { type } from "arktype";
import { refusal } from "./support.ts";

const big = (bytes: number): string => "x".repeat(bytes);

const dump = (bytes: number) =>
  tool({
    name: "dump",
    description: "Returns a long text.",
    input: type({}),
    run: () => big(bytes),
  });

const reader = (bytes = 20_000) =>
  agent({ name: "reader", instructions: "Read.", tools: [dump(bytes)] });

const outcomeOf = (events: readonly Event[]) =>
  events.find((e) => e.kind === "outcome.tools.run");

const size = (event: unknown): number => JSON.stringify(event).length;

test("a node given no blob store (`ports.blobs`) keeps one in memory (`createBlobsMemory()`): a tool's large result leaves the log for it and reads back whole [blob.store.every-node]", async () => {
  await using app = testRuntime({
    replies: [dump(0).calls({}), "Done."],
  });
  const { runId, status } = await app.operator.run(reader(), { input: "Go." });
  expect(status).toBe("completed");
  const stored = await app.operator.events(runId, { stored: true });
  const filled = await app.operator.events(runId);
  expect(stored.every((e) => size(e) < SPILL_OVER_BYTES)).toBe(true);
  expect(outcomeOf(stored)?.blobs?.map((b) => b.path)).toEqual([
    "/result/output/result/content",
  ]);
  expect(JSON.stringify(outcomeOf(filled))).toContain(big(20_000));
});

test("a run whose payloads all stay in their events names no blob: its log is as it was [blob.spill.under-stays]", async () => {
  await using app = testRuntime({
    replies: [dump(0).calls({}), "Done."],
  });
  const { runId } = await app.operator.run(reader(10), { input: "Go." });
  const stored = await app.operator.events(runId, { stored: true });
  expect(stored.some((e) => e.blobs !== undefined)).toBe(false);
  expect(stored).toEqual(await app.operator.events(runId));
});

test("with a blob store, a start too large for what stays in its event is refused without asking for one [value.too-large.append]", async () => {
  await using app = testRuntime({ replies: ["Hi."] });
  const started = await refusal(
    app.operator.start(reader(), { input: "Go.", principal: big(300_000) }),
  );
  expect(started.code).toBe("too-large");
  expect(started.message).toContain(
    "even with its payloads in the node's blob store",
  );
});

test("given a blob store, a start whose input is over 262144 bytes is spilled and the executor reads the run filled: the model is shown the input [executor.blobs.filled][blob.spill.over]", async () => {
  await using app = testRuntime({
    stores: memory(),
    replies: ["Read it."],
  });
  const { runId, status } = await app.operator.run(reader(), {
    input: big(300_000),
  });
  expect(status).toBe("completed");
  const stored = await app.operator.events(runId, { stored: true });
  expect(stored.every((e) => size(e) < SPILL_OVER_BYTES)).toBe(true);
  const turn = (await app.operator.events(runId)).find(
    (e) => e.kind === "turn.appended",
  );
  expect(JSON.stringify(turn)).toContain(big(300_000));
});

test("an input sent over 262144 bytes is spilled by the node and filled by the executor that takes it [log.append.bounded.blobs][input.push.spills-first][executor.blobs.filled][blob.spill.over]", async () => {
  // The message is taken while the run waits for the port's list of tools.
  const plain = agent({
    name: "plain",
    instructions: "Read.",
    tools: "port",
  });
  await using app = testRuntime({ replies: ["One.", "Two."] });
  const runId = await app.operator.start(plain, { input: "Go." });
  await app.operator.send(runId, big(300_000));
  expect((await app.operator.run(runId)).status).toBe("completed");
  const stored = await app.operator.events(runId, { stored: true });
  expect(stored.every((e) => size(e) < SPILL_OVER_BYTES)).toBe(true);
  const message = (await app.operator.events(runId)).find(
    (e) => e.kind === "input.message",
  );
  expect(JSON.stringify(message)).toContain(big(300_000));
});

test("the chain covers a log as stored, each blob's name and not its value: a signed log `eraseRun` erased keeps every event as it was and still verifies, though it reads with its values absent [erase.run.keeps-log][blob.entry.chain]", async () => {
  const integrity = createIntegritySha256();
  const schemes = [integrity];
  await using app = testRuntime({
    integrity,
    spill: { over: 0 },
    replies: ["A secret."],
  });
  const { runId } = await app.operator.run(reader(), { input: "Tell me." });
  const before = await app.operator.events(runId, { stored: true });
  expect((await verifyLog(before, { schemes })).ok).toBe(true);
  const filled = await app.operator.events(runId);
  expect(await verifyLog(filled, { schemes })).toMatchObject({
    ok: false,
    reason: expect.stringContaining("verify a log as stored"),
  });

  await app.operator.erase(runId);
  const after = await app.operator.events(runId, { stored: true });
  expect(after.slice(0, -1)).toEqual([...before]);
  expect(after.at(-1)?.kind).toBe("values.erased");
  expect((await verifyLog(after, { schemes })).ok).toBe(true);
  const read = readRun(await app.operator.events(runId));
  expect(read.ok && read.absent.length > 0).toBe(true);
  expect(JSON.stringify(await app.operator.events(runId))).not.toContain(
    "secret",
  );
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
  await using app = testRuntime({
    spill: { over: 0 },
    adapters: {
      payments: payments.adapter({
        charge: () => ({ ok: true, output: { chargeId: "ch" } }),
      }),
    },
  });
  const done = await app.operator.run(order);
  expect(payments.read(done.state)).toEqual({ total: 5 });
  await app.operator.erase(done.runId);
  const read = readRun(await app.operator.events(done.runId), {
    modules: [payments],
  });
  if (!read.ok) throw new Error(read.error.message);
  expect(payments.read(read.state)).toEqual({ total: 0 });
  expect(read.absent.map((a) => a.kind)).toContain("intent.payments:charge");
});

test("the `values-inline` refusal of `eraseRun` counts the values kept in events, names the first and the node's spill threshold, and says to delete the run or spill every value (`spill: { over: 0 }`) [erase.run.inline-message]", async () => {
  const plain = agent({ name: "plain", instructions: "Read." });
  await using app = testRuntime({ replies: ["Hi."] });
  const { runId } = await app.operator.run(plain, { input: "Go." });
  const refused = await refusal(app.operator.erase(runId));
  expect(refused.code).toBe("values-inline");
  // The trigger, two turns, the model's answer and the run's output.
  expect(refused.message).toBe(
    `run ${runId} holds 5 values in its events, which are never changed, the first at seq 1 /trigger/payload: this node keeps values of up to 16384 bytes in their events; delete the run instead, or run the node with spill: { over: 0 } so every value of a run is erasable`,
  );
});
