// Following and branching a local run: `watch` as the hub's `/stream` is,
// `fork` over the protocol's `forkRun`, and what a pending `run` does when
// the run is cancelled or the runtime disposed under it.

import { expect, test } from "bun:test";
import { agent } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";
import type { Event } from "@corbits-experimental/core-protocol";

const chat = agent({
  name: "chat",
  instructions: "Chat.",
  conversation: true,
});

async function kinds(events: AsyncIterable<Event>): Promise<string[]> {
  const seen: string[] = [];
  for await (const event of events) seen.push(event.kind);
  return seen;
}

test("a node resolves the `wait` of `followEvents` on its next append to the run: a local runtime's `watch` yields the log as it grows and ends after the terminal event [log.read.follow.wait]", async () => {
  await using app = testRuntime({ replies: ["Hi."] });
  const runId = await app.operator.start(chat, { input: "hello" });
  expect(runId).not.toStartWith("run-");
  const watched = kinds(app.operator.watch(runId));
  await app.operator.run(runId);
  await app.operator.cancel(runId, { reason: "done" });
  await app.operator.run(runId);
  const logged = (await app.operator.events(runId)).map((event) => event.kind);
  expect(await watched).toEqual(logged);
  expect(logged.at(-1)).toBe("run.cancelled");
});

test("a node resolves the `wait` of `followEvents` on `signal`: a `watch` that has read everything ends when the runtime is disposed [log.read.follow.wait]", async () => {
  const app = testRuntime({ replies: ["Hi."] });
  const runId = await app.operator.start(chat, { input: "hello" });
  const events = app.operator.watch(runId)[Symbol.asyncIterator]();
  expect((await events.next()).value?.kind).toBe("run.started");
  const waiting = events.next();
  await app[Symbol.asyncDispose]();
  expect((await waiting).done).toBe(true);
});

test("a fork carries on from the cut with the original left as it was [fork.starts]", async () => {
  await using app = testRuntime({
    replies: ["Pasta or rice?", "Pasta it is.", "Rice it is."],
  });
  const asked = await app.operator.run(chat, { input: "hello" });
  await app.operator.send(asked.runId, "Pasta.");
  expect((await app.operator.run(asked.runId)).reply).toBe("Pasta it is.");
  const forkId = await app.operator.fork(asked.runId, {
    through: asked.state.head,
  });
  await app.operator.send(forkId, "Rice.");
  const forked = await app.operator.run(forkId);
  expect(forked.reply).toBe("Rice it is.");
  expect((await app.operator.run(asked.runId)).reply).toBe("Pasta it is.");
  await expect(app.operator.fork(asked.runId, { through: 2 })).rejects.toThrow(
    "cannot be cut through seq 2",
  );
});

test("a pending run resolves the state the log holds when the runtime is disposed", async () => {
  const app = testRuntime({ replies: [] });
  const runId = await app.operator.start(chat, { input: "hello" });
  await app[Symbol.asyncDispose]();
  const cut = await app.operator.run(runId);
  expect(cut.status).toBe("running");
  expect(cut.waitingOn).toBeUndefined();
});
