// Streams whose store fails under them (rule `hub.shape.on-error`): the body
// does not carry the cause, so the hub's `onError` is told it.

import { expect, test } from "bun:test";
import { createHub } from "@corbits-experimental/core-hub";
import { createBlobsMemory } from "@corbits-experimental/core-protocol";
import { memoryPorts, OPERATOR, request, start } from "./index.ts";

const cause = new Error("the store is down");
const fail = (): Promise<never> => Promise.reject(cause);

// A hub over a log store that fails once `down` is called, and a blob store
// whose bytes fail as they are read; and what its `onError` was told.
function failing() {
  const ports = memoryPorts();
  let failed = false;
  const up = <T>(answer: () => Promise<T>): Promise<T> =>
    failed ? fail() : answer();
  const told: unknown[][] = [];
  const hub = createHub({
    ports: {
      ...ports,
      logStore: {
        ...ports.logStore,
        read: (...asked) => up(() => ports.logStore.read(...asked)),
        listRuns: (...asked) => up(() => ports.logStore.listRuns(...asked)),
      },
      blobs: {
        ...createBlobsMemory(),
        get: () => {
          const bytes = new ReadableStream<Uint8Array>({ pull: fail });
          return Promise.resolve({ size: 1, bytes });
        },
      },
    },
    tokens: { operator: [{ id: "operator", token: OPERATOR }] },
    onError: (...heard) => {
      told.push(heard);
    },
  });
  const down = (): void => {
    failed = true;
  };
  return { hub, told, down };
}

test("a run's stream whose store fails tells `onError` the cause with the run's id, and ends", async () => {
  const { hub, told, down } = failing();
  const runId = await start(hub);
  const response = await hub.fetch(request("GET", `/runs/${runId}/stream`));
  down();
  const text = await response.text();
  expect(text).toEndWith("\n\n");
  expect(told).toEqual([[cause, runId]]);
  await hub[Symbol.asyncDispose]();
});

test("a feed whose store fails tells `onError` the cause, and ends", async () => {
  const { hub, told, down } = failing();
  await start(hub);
  const response = await hub.fetch(request("GET", "/feed"));
  down();
  expect(await response.text()).toContain("event: runs");
  expect(told).toEqual([[cause, undefined]]);
  await hub[Symbol.asyncDispose]();
});

test("a stream its client left, or the hub closed, tells `onError` nothing", async () => {
  const { hub, told, down } = failing();
  const runId = await start(hub);
  const left = (
    await hub.fetch(request("GET", `/runs/${runId}/stream`))
  ).body!.getReader();
  await left.read();
  await left.cancel();
  const closed = await hub.fetch(request("GET", `/runs/${runId}/stream`));
  down();
  await hub[Symbol.asyncDispose]();
  await closed.text();
  expect(told).toEqual([]);
});

test("a blob whose bytes fail as they are read tells `onError` the cause with the run's id, over an operator's route and the binding's", async () => {
  const { hub, told } = failing();
  const runId = await start(hub);
  const blob = `sha256-${"a".repeat(64)}`;
  const operator = request("GET", `/runs/${runId}/blobs/${blob}`);
  await expect((await hub.fetch(operator)).bytes()).rejects.toThrow();
  expect(told).toEqual([[cause, runId]]);
  const binding = request("POST", "/ports/blobs/get", { runId, blob });
  await expect((await hub.fetch(binding)).bytes()).rejects.toThrow();
  expect(told).toEqual([
    [cause, runId],
    [cause, runId],
  ]);
});
