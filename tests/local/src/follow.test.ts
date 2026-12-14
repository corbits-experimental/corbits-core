// Following and branching a local run: `watch` as the hub's `/stream` is,
// `fork` over the protocol's `forkRun`, deltas from the default model, and
// what a pending `run` does when the run is cancelled or the runtime
// disposed under it.

import { expect, test } from "bun:test";
import { createLocalRuntime } from "@corbits-experimental/core-local";
import type { Event } from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";

const chat = defineAgent({
  id: "chat",
  systemPrompt: "Chat.",
  conversation: "open",
});

async function kinds(events: AsyncIterable<Event>): Promise<string[]> {
  const seen: string[] = [];
  for await (const event of events) seen.push(event.kind);
  return seen;
}

test("a node resolves the `wait` of `followEvents` on its next append to the run: a local runtime's `watch` yields the log as it grows and ends after the terminal event [log.read.follow.wait]", async () => {
  await using runtime = createLocalRuntime({ script: ["Hi."] });
  const runId = await runtime.start(chat, { input: "hello" });
  expect(runId).not.toStartWith("run-");
  const watched = kinds(runtime.watch(runId));
  await runtime.run(runId);
  await runtime.cancel(runId, { reason: "done" });
  await runtime.run(runId);
  const logged = (await runtime.events(runId)).map((event) => event.kind);
  expect(await watched).toEqual(logged);
  expect(logged.at(-1)).toBe("run.cancelled");
});

test("a node resolves the `wait` of `followEvents` on `signal`: a `watch` that has read everything ends when the runtime is disposed [log.read.follow.wait]", async () => {
  const runtime = createLocalRuntime({ script: ["Hi."] });
  const runId = await runtime.start(chat, { input: "hello" });
  const events = runtime.watch(runId)[Symbol.asyncIterator]();
  expect((await events.next()).value?.kind).toBe("run.started");
  const waiting = events.next();
  await runtime[Symbol.asyncDispose]();
  expect((await waiting).done).toBe(true);
});

test("a fork carries on from the cut with the original left as it was [fork.starts]", async () => {
  await using runtime = createLocalRuntime({
    script: ["Pasta or rice?", "Pasta it is.", "Rice it is."],
  });
  const asked = await runtime.run(chat, { input: "hello" });
  await runtime.send(asked.runId, "Pasta.");
  expect((await runtime.run(asked.runId)).reply).toBe("Pasta it is.");
  const forkId = await runtime.fork(asked.runId, { through: asked.state.head });
  await runtime.send(forkId, "Rice.");
  const forked = await runtime.run(forkId);
  expect(forked.reply).toBe("Rice it is.");
  expect((await runtime.run(asked.runId)).reply).toBe("Pasta it is.");
  await expect(runtime.fork(asked.runId, { through: 2 })).rejects.toThrow(
    "cannot be cut through seq 2",
  );
});

test("onDelta hears the default model's replies", async () => {
  const deltas: unknown[] = [];
  await using runtime = createLocalRuntime({
    script: ["Hi."],
    onDelta: (delta) => deltas.push(delta),
  });
  await runtime.run(chat, { input: "hello" });
  expect(deltas).toEqual([{ type: "text", text: "Hi." }]);
});

test("a pending run resolves the state the log holds when the runtime is disposed", async () => {
  const runtime = createLocalRuntime({ script: [] });
  const runId = await runtime.start(chat, { input: "hello" });
  await runtime[Symbol.asyncDispose]();
  const cut = await runtime.run(runId);
  expect(cut.status).toBe("running");
  expect(cut.waitingOn).toBeUndefined();
});
