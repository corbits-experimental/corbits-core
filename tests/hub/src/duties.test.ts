// A fork cut while its child is live, through the node's own `forkRun`.
// The duties the hub does on the append path (rules `hub.duties.*`) are data
// (conformance hub/http-duties.jsonl).

import { expect, test } from "bun:test";
import { forkRun, type RunId } from "@corbits-experimental/core-protocol";
import {
  appendAs,
  call,
  claim,
  live,
  memoryHub,
  start,
  type TestHub,
} from "./index.ts";

async function spawned(): Promise<TestHub & { parent: RunId; child: RunId }> {
  const testHub = memoryHub();
  const parent = await start(testHub.hub, "parent");
  const child = "child-1";
  await appendAs(testHub.hub, parent, [
    [
      "child.spawned",
      { childRunId: child, directorRef: "kid", input: { ref: "text:in" } },
    ],
  ]);
  return { ...testHub, parent, child };
}

test("a fork cut while its child is live is released unfinished, so offered; children are not copied: the copy's children view names the original's child run, which the fork owes nothing [fork.children.not-copied][fork.released-unfinished]", async () => {
  const { hub, ports, parent, child } = await spawned();
  const node = { ports, executorId: "node", states: { forget: () => {} } };
  const through = await ports.logStore.head({ runId: parent }, live());
  const fork = "fork-1";
  expect(await forkRun(node, { from: parent, through, runId: fork })).toEqual({
    ok: true,
    runId: fork,
  });
  expect(await claim(hub)).toContain(fork);
  const view = async (runId: string): Promise<unknown> =>
    (await call<{ state: { children: unknown } }>(hub, "GET", `/runs/${runId}`))
      .body.state.children;
  expect(JSON.stringify(await view(fork))).toContain(child);
  expect(await view(fork)).toEqual(await view(parent));
  expect(await ports.inbox.pull({ runId: child, max: 10 }, live())).toEqual([]);
});
