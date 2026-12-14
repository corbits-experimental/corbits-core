// The hub client's erasure of many runs by their labels (rules `hub.erase-runs.*`): a
// loop over the runs a label lists, which a conversation of single
// requests does not state. The hub's erasure rows are conformance
// hub/http-erasure*.jsonl.

import { expect, test } from "bun:test";
import {
  createHubClient,
  type HubClient,
  type HubError,
} from "@corbits-experimental/core-client";
import type { RunId } from "@corbits-experimental/core-protocol";
import { appendAs, live, memoryHub, OPERATOR } from "./index.ts";

const SECRET = "My PIN is 4921.";

// The whole sentence, not its digits alone: those turn up by chance in the
// salted blob names and hashes a read carries.
const readsAbsent = async (client: HubClient, runId: RunId) =>
  !JSON.stringify([
    await client.events(runId),
    await client.state(runId),
  ]).includes(SECRET);

test("`eraseRuns({ labels })` lists the runs carrying the labels not yet erased, erases each ended one and answers `{ erased, refused }`, a live one refused `run-live` without a `cancel`, and leaves other runs whole; `GET /runs?erased=true` then lists only the runs erased whole, and `?erased=false` only the others [hub.erase-runs.loop][hub.erase-runs.live][hub.runs.erased-filter]", async () => {
  const { hub } = memoryHub({ spill: { over: 0 } });
  const client = createHubClient(hub.connect(OPERATOR));
  const labels = { subject: "user-42" };
  const [ended, running, other] = await Promise.all([
    client.start("p", { input: SECRET, labels }),
    client.start("p", { input: SECRET, labels }),
    client.start("p", { input: SECRET }),
  ]);
  await appendAs(hub, ended, [["run.completed", {}]]);
  await appendAs(hub, other, [["run.completed", {}]]);
  const answer = await client.eraseRuns({ labels });
  expect(answer).toEqual({
    erased: [ended],
    refused: [
      { runId: running, error: expect.objectContaining({ code: "run-live" }) },
    ],
  });
  expect(await readsAbsent(client, ended)).toBe(true);
  expect(await readsAbsent(client, other)).toBe(false);
  const left = await client.runs({ labels, erased: false });
  expect(left.runs.map((row) => row.runId)).toEqual([running]);
  const gone = await client.runs({ labels, erased: true });
  expect(gone.runs.map((row) => row.runId)).toEqual([ended]);
});

const refusedCode = (asked: Promise<unknown>) =>
  asked.catch((error: HubError) => error.failure.code);

test("`deleteRuns({ labels })` deletes each ended run carrying the labels, its log and content, a run holding its values in its events that `eraseRuns` refuses `values-inline` too, answers `{ deleted, refused }`, a live one refused `run-live` without a `cancel`, and leaves other runs whole [hub.delete-runs.loop][hub.delete-runs.live]", async () => {
  const { hub } = memoryHub();
  const client = createHubClient(hub.connect(OPERATOR));
  const labels = { subject: "user-42" };
  const [inline, running, other] = await Promise.all([
    client.start("p", { input: SECRET, labels }),
    client.start("p", { input: SECRET, labels }),
    client.start("p", { input: SECRET }),
  ]);
  await appendAs(hub, inline, [["run.completed", {}]]);
  await appendAs(hub, other, [["run.completed", {}]]);
  const erased = await client.eraseRuns({ labels });
  expect(erased.refused).toContainEqual({
    runId: inline,
    error: expect.objectContaining({ code: "values-inline" }),
  });
  const answer = await client.deleteRuns({ labels });
  expect(answer).toEqual({
    deleted: [inline],
    refused: [
      { runId: running, error: expect.objectContaining({ code: "run-live" }) },
    ],
  });
  expect(await refusedCode(client.state(inline))).toBe("no-such-run");
  expect(await readsAbsent(client, other)).toBe(false);
  const left = await client.runs({ labels });
  expect(left.runs.map((row) => row.runId)).toEqual([running]);
});

test("`deleteRuns` given `cancel` cancels a live run and asks to delete it until it has ended [hub.delete-runs.live]", async () => {
  const { hub, ports } = memoryHub();
  const client = createHubClient(hub.connect(OPERATOR));
  const cancel = { reason: "erasure request" };
  const labels = { subject: "user-42" };
  const ended = await client.start("p", { input: SECRET, labels });
  const deleting = client.deleteRuns({ labels, cancel });
  // The executor of the run takes the cancel once `deleteRuns` has sent it.
  const taken = async (): Promise<unknown> => {
    const [queued] = await ports.inbox.pull({ runId: ended, max: 1 }, live());
    if (queued !== undefined) return queued.data;
    await Bun.sleep(5);
    return taken();
  };
  await appendAs(hub, ended, [
    ["input.cancel", await taken()],
    ["run.cancelled", {}],
  ]);
  expect(await deleting).toEqual({ deleted: [ended], refused: [] });
  expect(await refusedCode(client.state(ended))).toBe("no-such-run");
});

test("`deleteRuns` deletes a run `eraseRuns` erased whole, which `GET /runs?erased=true` still lists [hub.delete-runs.loop]", async () => {
  const { hub } = memoryHub({ spill: { over: 0 } });
  const client = createHubClient(hub.connect(OPERATOR));
  const labels = { subject: "user-42" };
  const runId = await client.start("p", { input: SECRET, labels });
  await appendAs(hub, runId, [["run.completed", {}]]);
  expect(await client.eraseRuns({ labels })).toEqual({
    erased: [runId],
    refused: [],
  });
  const erased = await client.runs({ labels, erased: true });
  expect(erased.runs.map((row) => row.runId)).toEqual([runId]);
  expect(await client.deleteRuns({ labels })).toEqual({
    deleted: [runId],
    refused: [],
  });
  expect(await refusedCode(client.state(runId))).toBe("no-such-run");
});

test("`deleteRuns` given `cancel` deletes a run that ended after it was listed, whose cancel is refused `run-ended` [hub.remove-runs.ended-meanwhile]", async () => {
  const { hub } = memoryHub();
  const labels = { subject: "user-42" };
  const connection = hub.connect(OPERATOR);
  const runId = await createHubClient(connection).start("p", {
    input: SECRET,
    labels,
  });
  // The run ends between the listing and the cancel, as a child does when
  // its cancelled parent's end cancels it first.
  const client = createHubClient({
    ...connection,
    fetch: async (url, init) => {
      if (init?.method === "POST" && url.endsWith(`/runs/${runId}/cancel`)) {
        await appendAs(hub, runId, [["run.completed", {}]]);
      }
      return connection.fetch(url, init);
    },
  });
  const cancel = { reason: "erasure request" };
  expect(await client.deleteRuns({ labels, cancel })).toEqual({
    deleted: [runId],
    refused: [],
  });
  expect(await refusedCode(client.state(runId))).toBe("no-such-run");
});

test("`deleteRuns` given a `signal` stops waiting on a cancelled run that has not ended once it aborts, and refuses the run with the last failure its delete was answered [hub.remove-runs.signal]", async () => {
  const { hub, ports } = memoryHub();
  const client = createHubClient(hub.connect(OPERATOR));
  const labels = { subject: "user-42" };
  const runId = await client.start("p", { input: SECRET, labels });
  const aborts = new AbortController();
  const deleting = client.deleteRuns({
    labels,
    cancel: { reason: "erasure request" },
    signal: aborts.signal,
  });
  // The cancel is sent, and no executor ever takes it.
  const sent = async (): Promise<void> => {
    const [queued] = await ports.inbox.pull({ runId, max: 1 }, live());
    if (queued !== undefined) return;
    await Bun.sleep(5);
    return sent();
  };
  await sent();
  aborts.abort();
  expect(await deleting).toEqual({
    deleted: [],
    refused: [{ runId, error: expect.objectContaining({ code: "run-live" }) }],
  });
  const left = await client.runs({ labels });
  expect(left.runs.map((row) => row.runId)).toEqual([runId]);
});
