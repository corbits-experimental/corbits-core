// Erasing named values of a run (rules `erase.values.*`): of a live run only
// those its state no longer holds, and an executor then drives the run on
// without them; a value its state holds and its blob store lost still stops
// the run.

import { expect, test } from "bun:test";
import { agent, memory } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";
import type { Event } from "@corbits-experimental/core-protocol";
import { refusal } from "./support.ts";

const clerk = agent({
  name: "clerk",
  instructions: "Note.",
  conversation: true,
});

// Each value of the kind given, by seq and path, that holds `text`.
const valuesOf = (events: readonly Event[], kind: string, text: string) =>
  events
    .filter((e) => e.kind === kind && JSON.stringify(e.data).includes(text))
    .flatMap((e) => (e.blobs ?? []).map(({ path }) => ({ seq: e.seq, path })));

test("of a live run, a value its state holds is refused value-in-use, one it does not is erased, and a cold runtime drives the run on [erase.values.in-use#held]", async () => {
  const stores = memory();
  const options = { stores, spill: { over: 0 }, uses: [clerk] };
  await using app = testRuntime({
    ...options,
    replies: ["Hi.", "Noted."],
  });
  const { runId } = await app.operator.run(clerk, { input: "Hello." });
  await app.operator.send(runId, "My PIN is 4921.");
  await app.operator.run(runId);
  const events = await app.operator.events(runId);
  const message = valuesOf(events, "input.message", "PIN is 4921");
  const turn = valuesOf(events, "turn.appended", "PIN is 4921");
  const held = await refusal(app.operator.erase(runId, [...message, ...turn]));
  expect(held.code).toBe("value-in-use");
  expect(held.message).toContain(
    `its state holds seq ${String(turn[0]?.seq)} /turn/content: a turn is held until a turn.compacted covers it`,
  );
  await app.operator.erase(runId, message);
  expect(
    JSON.stringify(await app.operator.events(runId, { stored: true })),
  ).not.toContain("PIN is 4921");
  await using cold = testRuntime({
    ...options,
    replies: ["Still here."],
  });
  await cold.operator.send(runId, "Are you there?");
  expect(await cold.operator.run(runId)).toMatchObject({
    status: "running",
    reply: "Still here.",
  });
});

test("a value the live run's state holds whose blob was lost stops the run blobs-absent, with the message `run <id> names values its blob store does not hold: seq <n> <path> <blob>`, one entry for each value [exec.cycle.blobs-absent][executor.blobs.absent][executor.blobs.absent.message]", async () => {
  const stores = memory();
  const options = { stores, spill: { over: 0 }, uses: [clerk] };
  await using app = testRuntime({ ...options, replies: ["Hi."] });
  const { runId } = await app.operator.run(clerk, { input: "Hello." });
  const stored = await app.operator.events(runId, { stored: true });
  const turn = stored.find((e) => e.kind === "turn.appended");
  const ids = (turn?.blobs ?? []).map((b) => b.blob);
  await stores.blobs.delete({ runId, ids });
  await using cold = testRuntime({ ...options, replies: ["Again."] });
  await cold.operator.send(runId, "Still there?");
  const refused = await refusal(cold.operator.run(runId));
  expect(refused.code).toBe("blobs-absent");
  const named = (turn?.blobs ?? []).map(
    (b) => `seq ${String(turn?.seq)} ${b.path} ${b.blob}`,
  );
  expect(named.length).toBeGreaterThan(0);
  expect(refused.message).toBe(
    `run ${runId} names values its blob store does not hold: ${named.join(", ")}`,
  );
});

test("nothing is kept of a run refused blobs-absent: once its blob store holds the values again the same executor's next `run` drives it [executor.blobs.absent.nothing-kept]", async () => {
  const base = memory();
  let hidden = false;
  const blobs: typeof base.blobs = {
    ...base.blobs,
    get: async (req, signal) =>
      hidden ? undefined : await base.blobs.get(req, signal),
  };
  const options = {
    stores: { ...base, blobs },
    spill: { over: 0 },
    uses: [clerk],
  };
  await using app = testRuntime({ ...options, replies: ["Hi."] });
  const { runId } = await app.operator.run(clerk, { input: "Hello." });
  await using cold = testRuntime({ ...options, replies: ["Again."] });
  await cold.operator.send(runId, "Still there?");
  hidden = true;
  const refused = await refusal(cold.operator.run(runId));
  expect(refused.code).toBe("blobs-absent");
  hidden = false;
  expect(await cold.operator.run(runId)).toMatchObject({
    status: "running",
    reply: "Again.",
  });
});

test("each copy of a content is its own value, which the caller names: erasing one message leaves another of the same content whole [erase.values.copies]", async () => {
  await using app = testRuntime({
    stores: memory(),
    spill: { over: 0 },
    replies: ["Hi.", "Noted."],
  });
  const { runId } = await app.operator.run(clerk, { input: "Hello." });
  await app.operator.send(runId, "My PIN is 4921.");
  await app.operator.run(runId);
  await app.operator.send(runId, "My PIN is 4921.");
  await app.operator.run(runId);
  const copies = valuesOf(
    await app.operator.events(runId),
    "input.message",
    "PIN is 4921",
  );
  expect(copies).toHaveLength(2);
  await app.operator.erase(runId, copies.slice(0, 1));
  const left = valuesOf(
    await app.operator.events(runId),
    "input.message",
    "PIN is 4921",
  );
  expect(left).toEqual(copies.slice(1));
});
