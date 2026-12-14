// A queued timer firing outlives the hub process that queued it (rule
// timer.outlives). How firings move and are taken back is data (conformance
// hub/http-duties.jsonl).

import { expect, test } from "bun:test";
import { timerInput } from "@corbits-experimental/core-protocol";
import { appendAs, claim, clocked, live, memoryHub, start } from "./index.ts";

test("a firing a hub process queued is in the inbox, not held by the process: a second process over the same stores, started after the first is gone, finds it due at its time [timer.outlives]", async () => {
  const time = clocked();
  const first = memoryHub({ clock: time.now });
  const runId = await start(first.hub);
  const at = time.at(1_000);
  await appendAs(first.hub, runId, [["timer.set", { timerId: "t", at }]]);
  const { hub, ports } = memoryHub({ clock: time.now, ports: first.ports });
  expect(await ports.inbox.pull({ runId, max: 10 }, live())).toEqual([]);
  time.pass(1_000);
  expect(await claim(hub)).toEqual([runId]);
  const pulled = await ports.inbox.pull({ runId, max: 10 }, live());
  expect(pulled).toEqual([timerInput("t")]);
});
