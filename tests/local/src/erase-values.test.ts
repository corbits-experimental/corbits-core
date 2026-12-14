import { createBlobsMemory } from "@corbits-experimental/core-protocol";
// Erasing named values of a run (rules `erase.values.*`): of a live run only
// those its state no longer holds, and an executor then drives the run on
// without them; a value its state holds and its blob store lost still stops
// the run.

import { expect, test } from "bun:test";
import { createLocalRuntime } from "@corbits-experimental/core-local";
import type { Event } from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";
import { memoryStores, refusal } from "./support.ts";

const agent = defineAgent({
  id: "clerk",
  systemPrompt: "Note.",
  conversation: "open",
});

const stores = () => ({ ...memoryStores(), blobs: createBlobsMemory() });

// Each value of the kind given, by seq and path, that holds `text`.
const valuesOf = (events: readonly Event[], kind: string, text: string) =>
  events
    .filter((e) => e.kind === kind && JSON.stringify(e.data).includes(text))
    .flatMap((e) => (e.blobs ?? []).map(({ path }) => ({ seq: e.seq, path })));

test("of a live run, a value its state holds is refused value-in-use, one it does not is erased, and a cold runtime drives the run on [erase.values.in-use#held]", async () => {
  const ports = stores();
  const options = { ports, spill: { over: 0 }, directors: [agent] };
  await using runtime = createLocalRuntime({
    ...options,
    script: ["Hi.", "Noted."],
  });
  const { runId } = await runtime.run(agent, { input: "Hello." });
  await runtime.send(runId, "My PIN is 4921.");
  await runtime.run(runId);
  const events = await runtime.events(runId);
  const message = valuesOf(events, "input.message", "PIN is 4921");
  const turn = valuesOf(events, "turn.appended", "PIN is 4921");
  const held = await refusal(runtime.erase(runId, [...message, ...turn]));
  expect(held.failure.code).toBe("value-in-use");
  expect(held.message).toContain(
    `its state holds seq ${String(turn[0]?.seq)} /turn/content: a turn is held until a turn.compacted covers it`,
  );
  await runtime.erase(runId, message);
  expect(
    JSON.stringify(await runtime.events(runId, { stored: true })),
  ).not.toContain("PIN is 4921");
  await using cold = createLocalRuntime({
    ...options,
    script: ["Still here."],
  });
  await cold.send(runId, "Are you there?");
  expect(await cold.run(runId)).toMatchObject({
    status: "running",
    reply: "Still here.",
  });
});

test("a value the live run's state holds whose blob was lost stops the run blobs-absent, with the message `run <id> names values its blob store does not hold: seq <n> <path> <blob>`, one entry for each value [reading.absent.not-driven][executor.blobs.absent][executor.blobs.absent.message]", async () => {
  const ports = stores();
  const options = { ports, spill: { over: 0 }, directors: [agent] };
  await using runtime = createLocalRuntime({ ...options, script: ["Hi."] });
  const { runId } = await runtime.run(agent, { input: "Hello." });
  const stored = await runtime.events(runId, { stored: true });
  const turn = stored.find((e) => e.kind === "turn.appended");
  const ids = (turn?.blobs ?? []).map((b) => b.blob);
  await ports.blobs.delete({ runId, ids });
  await using cold = createLocalRuntime({ ...options, script: ["Again."] });
  await cold.send(runId, "Still there?");
  const refused = await refusal(cold.run(runId));
  expect(refused.failure.code).toBe("blobs-absent");
  const named = (turn?.blobs ?? []).map(
    (b) => `seq ${String(turn?.seq)} ${b.path} ${b.blob}`,
  );
  expect(named.length).toBeGreaterThan(0);
  expect(refused.failure.message).toBe(
    `run ${runId} names values its blob store does not hold: ${named.join(", ")}`,
  );
});

test("nothing is kept of a run refused blobs-absent: once its blob store holds the values again the same executor's next `run` drives it [executor.blobs.absent.nothing-kept]", async () => {
  const base = stores();
  let hidden = false;
  const blobs: typeof base.blobs = {
    ...base.blobs,
    get: async (req, signal) =>
      hidden ? undefined : await base.blobs.get(req, signal),
  };
  const options = {
    ports: { ...base, blobs },
    spill: { over: 0 },
    directors: [agent],
  };
  await using runtime = createLocalRuntime({ ...options, script: ["Hi."] });
  const { runId } = await runtime.run(agent, { input: "Hello." });
  await using cold = createLocalRuntime({ ...options, script: ["Again."] });
  await cold.send(runId, "Still there?");
  hidden = true;
  const refused = await refusal(cold.run(runId));
  expect(refused.failure.code).toBe("blobs-absent");
  hidden = false;
  expect(await cold.run(runId)).toMatchObject({
    status: "running",
    reply: "Again.",
  });
});

test("each copy of a content is its own value, which the caller names: erasing one message leaves another of the same content whole [erase.values.copies]", async () => {
  await using runtime = createLocalRuntime({
    ports: stores(),
    spill: { over: 0 },
    script: ["Hi.", "Noted.", "Noted."],
  });
  const { runId } = await runtime.run(agent, { input: "Hello." });
  await runtime.send(runId, "My PIN is 4921.");
  await runtime.run(runId);
  await runtime.send(runId, "My PIN is 4921.");
  await runtime.run(runId);
  const copies = valuesOf(
    await runtime.events(runId),
    "input.message",
    "PIN is 4921",
  );
  expect(copies).toHaveLength(2);
  await runtime.erase(runId, copies.slice(0, 1));
  const left = valuesOf(
    await runtime.events(runId),
    "input.message",
    "PIN is 4921",
  );
  expect(left).toEqual(copies.slice(1));
});
