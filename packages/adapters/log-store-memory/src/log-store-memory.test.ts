import { expect, test } from "bun:test";
import { type NewEvent } from "@corbits-experimental/core-protocol";
import {
  logStoreCases,
  logStoreNodeCases,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createLogStoreMemory } from "./index.ts";

conformance(
  "log-store-memory",
  () =>
    Promise.resolve({
      port: createLogStoreMemory(),
    }),
  [...logStoreCases, ...logStoreNodeCases],
);

test("log-store-memory freezes an event as it comes in, the caller's object too, and reads it out as stored: it can be changed neither after append nor once read [adapter.log-store.memory.frozen]", async () => {
  const store = createLogStoreMemory();
  const signal = new AbortController().signal;
  const runId = "run";
  const data = { message: "original" };
  const event: NewEvent = {
    v: 1,
    runId,
    id: "ev-1",
    at: "2026-11-24T10:00:00.000Z",
    actor: {
      executorId: "x",
      lease: 1,
    },
    kind: "checkpoint",
    data,
  };
  await store.append(
    {
      runId,
      expectedSeq: 0,
      lease: 1,
      events: [event],
    },
    signal,
  );
  expect(() => Object.assign(data, { message: "changed" })).toThrow();
  const [read] = await store.read({ runId }, signal);
  expect(() =>
    Object.assign(read?.data ?? {}, { message: "changed" }),
  ).toThrow();
  const [again] = await store.read({ runId }, signal);
  expect(again?.data).toEqual({ message: "original" });
});

test("a `listRuns` cursor is the number of its last run's latest append that added events, the store counting them from 1, so a page asked with it resumes after that run [adapter.log-store.cursor]", async () => {
  const store = createLogStoreMemory();
  const signal = new AbortController().signal;
  const touch = (runId: string, expectedSeq: number): Promise<unknown> => {
    const id = `${runId}-${String(expectedSeq)}`;
    const actor = { executorId: "x", lease: 1 };
    const at = "2026-11-24T10:00:00.000Z";
    const data = { message: id };
    const event = { v: 1, runId, id, at, actor, kind: "checkpoint", data };
    const events = [event as NewEvent];
    return store.append({ runId, expectedSeq, lease: 1, events }, signal);
  };
  await touch("a", 0);
  await touch("b", 0);
  await touch("a", 1);
  const page = await store.listRuns({ limit: 1 }, signal);
  expect(page).toEqual({ runIds: ["b"], cursor: "2" });
  const next = await store.listRuns({ cursor: "2" }, signal);
  expect(next).toEqual({ runIds: ["a"], cursor: "3" });
});

test("an append with a value that cannot be frozen throws and keeps none of its events, nor its lease", async () => {
  const store = createLogStoreMemory();
  const signal = new AbortController().signal;
  const runId = "run";
  const checkpoint = { kind: "checkpoint", data: { message: "a" } };
  const append = (expectedSeq: number, lease: number, given: object[]) => {
    const events = given.map((event, i) => ({
      v: 1,
      runId,
      id: `ev-${String(expectedSeq + i)}`,
      at: "2026-11-24T10:00:00.000Z",
      actor: { executorId: "x", lease },
      ...event,
    })) as NewEvent[];
    return store.append({ runId, expectedSeq, lease, events }, signal);
  };
  await append(0, 1, [checkpoint]);
  const trigger = { type: "manual", payload: new Uint8Array([2]) };
  const unfit = {
    kind: "run.started",
    data: { directorRef: "d", trigger, principal: "x" },
  };
  await expect(append(1, 2, [checkpoint, unfit])).rejects.toThrow(TypeError);
  expect(await store.head({ runId }, signal)).toBe(1);
  expect(await append(1, 1, [checkpoint])).toEqual({ ok: true, head: 2 });
});
