// What wakes a stream that has sent everything (rules `hub.stream.*`): the
// hub's own append, which stream.test.ts shows, or its next poll of the
// store, for an append another process made.

import { expect, test } from "bun:test";
import { createHubClient } from "@corbits-experimental/core-client";
import { appendPastHub, memoryHub, OPERATOR } from "./index.ts";

test("a node resolves the `wait` of `followEvents` at a poll: a hub's stream that has sent everything sends, within the hub's poll of 500 ms, an event appended to the store past the hub, an append that wakes no one [log.read.follow.wait]", async () => {
  const { hub, ports } = memoryHub();
  const client = createHubClient(hub.connect(OPERATOR));
  const runId = await client.start("p");
  const events = client.stream(runId)[Symbol.asyncIterator]();
  expect((await events.next()).value?.kind).toBe("run.started");
  const next = events.next();
  // The stream has read everything and waits.
  expect(await Promise.race([next, Bun.sleep(50)])).toBeUndefined();
  const appended = Date.now();
  await appendPastHub(ports, runId, [["checkpoint", { message: "late" }]]);
  expect((await next).value?.kind).toBe("checkpoint");
  expect(Date.now() - appended).toBeLessThan(1_000);
  await events.return?.();
});
