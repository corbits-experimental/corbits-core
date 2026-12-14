import { expect, test } from "bun:test";
import { createExecutor } from "@corbits-experimental/core-executor";
import { FORMAT, forkRun } from "@corbits-experimental/core-protocol";
import {
  executorFor,
  goldenLogs,
  listTools,
  ok,
  scriptedDirector,
  type Stores,
} from "@corbits-experimental/core-protocol/conformance";
import { memoryStores, setup } from "./harness.ts";

// What a fork copies and refuses is data: the cuts of every golden log in
// conformance/verdicts/fork-cut.jsonl, and the fork's store calls in
// conformance/conversations/node-fork.jsonl. These two need an executor
// and a random id.

const node = (stores: Stores): Parameters<typeof forkRun>[0] => ({
  ports: stores,
  executorId: "hub",
});

test("a fork cut with an intent in flight is recovered and runs on, every event `startRun`, the executor and `forkRun` wrote carrying the `v` `FORMAT` [fork.recovered][format.v.writer]", async () => {
  const director = scriptedDirector({
    started: [listTools("i1")],
    i1: [{ type: "complete" }],
  });
  const original = await setup({ "tools.list": ok({ tools: [] }) }, director);
  await original.start();
  const forked = await forkRun(node(original.stores), {
    from: original.runId,
    through: 3,
    runId: "fork",
  });
  expect(forked).toEqual({ ok: true, runId: "fork" });
  const executor = executorFor(
    createExecutor,
    original.ports,
    director,
    "exec-b",
  );
  expect((await executor.run("fork")).status).toBe("done");
  const log = await original.stores.logStore.read({ runId: "fork" });
  const kinds: string[] = log.map((event) => event.kind);
  expect(kinds).toEqual(await original.kinds());
  const from = await original.stores.logStore.read({ runId: original.runId });
  expect(new Set([...from, ...log].map((e) => e.v))).toEqual(new Set([FORMAT]));
});

test("forkRun given no runId and no node.ids mints a UUID, as the reference mints its ids [fork.run-id][id.mint.uuid]", async () => {
  const stores = memoryStores();
  const [first] = goldenLogs["recovery"] ?? [];
  const runId = "run-1";
  const { seq: _seq, ...started } = first ?? ({} as never);
  await stores.logStore.append({
    runId,
    expectedSeq: 0,
    lease: 1,
    events: [{ ...started, runId }] as never,
  });
  const forked = await forkRun(node(stores), { from: runId, through: 1 });
  expect(forked.ok ? forked.runId : "").toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u,
  );
});
