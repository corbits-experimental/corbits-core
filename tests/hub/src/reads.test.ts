// Reads of a run through the hub and its client (rules `hub.read.*`): spilled
// values put back, and the stream and the feed as a caller follows them.

import { expect, test } from "bun:test";
import { createHubClient } from "@corbits-experimental/core-client";
import type { Hub } from "@corbits-experimental/core-hub";
import type { Event } from "@corbits-experimental/core-protocol";
import { appendAs, BASE, memoryHub, OPERATOR } from "./index.ts";

test("a read of a run whose value the hub spilled puts the value back from its blob: the run's events, its stream, its report and its `status` view hold it whole, and only `?stored` reads the blob's name in its place [hub.read.filled]", async () => {
  const { hub } = memoryHub({ spill: { over: 0 } });
  const client = createHubClient(hub.connect(OPERATOR));
  const secret = "s".repeat(64);
  const runId = await client.start("p", { input: { secret } });
  await appendAs(hub, runId, [["run.completed", {}]]);
  const stored = await client.events(runId, { stored: true });
  expect(stored[0]?.blobs).toHaveLength(1);
  expect(JSON.stringify(stored)).not.toContain(secret);
  const streamed: Event[] = [];
  for await (const event of client.stream(runId)) streamed.push(event);
  const payload = { trigger: { payload: { secret } } };
  expect((await client.events(runId))[0]?.data).toMatchObject(payload);
  expect(streamed[0]?.data).toMatchObject(payload);
  const report = await client.state(runId);
  expect(report.state.status).toMatchObject(payload);
  expect(await client.view(runId, "status")).toMatchObject(payload);
});

test("the client's `stream` is an async iterable of `Event`s that ends on `signal`, though the run has not ended [client.stream.ends]", async () => {
  const { hub } = memoryHub();
  const client = createHubClient(hub.connect(OPERATOR));
  const runId = await client.start("p");
  const stop = new AbortController();
  const seen: Event[] = [];
  for await (const event of client.stream(runId, { signal: stop.signal })) {
    seen.push(event);
    stop.abort();
  }
  expect(seen.map((event) => [event.seq, event.kind])).toEqual([
    [1, "run.started"],
  ]);
  expect((await client.state(runId)).status).toBe("running");
});

test("the client's `feed` yields each `RunsPage` of `GET /feed`, opens the feed again when the hub goes away and carries on with the runs that changed since, until `signal` [client.feed][client.stream.reconnect]", async () => {
  const first = memoryHub();
  let current: Hub = first.hub;
  const client = createHubClient({
    endpoint: BASE,
    token: OPERATOR,
    fetch: (url, init) => current.fetch(url, init),
  });
  const before = await client.start("p");
  const stop = new AbortController();
  const pages: (string | undefined)[][] = [];
  for await (const page of client.feed({ signal: stop.signal })) {
    pages.push(page.runs.map((row) => row.runId));
    if (pages.length === 2) stop.abort();
    if (pages.length !== 1) continue;
    await first.hub[Symbol.asyncDispose]();
    current = memoryHub({ ports: first.ports, ids: () => "after" }).hub;
    await client.start("p");
  }
  expect(pages).toEqual([[before], ["after"]]);
});
