import { expect, test } from "bun:test";
import { createHubClient } from "@corbits-experimental/core-client";
import type { Hub } from "@corbits-experimental/core-hub";
import type { Event, RunsPage } from "@corbits-experimental/core-protocol";
import {
  appendAs,
  appendPastHub,
  BASE,
  memoryHub,
  OPERATOR,
  request,
  start,
} from "./index.ts";

interface Frame {
  readonly id: string;
  readonly event: string;
  readonly data: unknown;
}

interface Reader {
  read(): Promise<{ done: boolean; value?: Uint8Array | undefined }>;
}

function parse(part: string): Frame {
  const field = (name: string): string =>
    part
      .split("\n")
      .find((line) => line.startsWith(`${name}: `))
      ?.slice(name.length + 2) ?? "";
  const data = JSON.parse(field("data")) as unknown;
  return { id: field("id"), event: field("event"), data };
}

// Reads SSE frames, comments skipped, until `count` have arrived or the
// stream ends.
function framesOf(reader: Reader): (count: number) => Promise<Frame[]> {
  let buffered = "";
  const more = async (count: number, got: Frame[]): Promise<Frame[]> => {
    const parts = buffered.split("\n\n");
    buffered = parts.pop() ?? "";
    const frames = parts.filter((part) => !part.startsWith(":"));
    const all = [...got, ...frames.map((part) => parse(part))];
    if (all.length >= count) return all;
    const { value, done } = await reader.read();
    if (done || value === undefined) return all;
    buffered += new TextDecoder().decode(value);
    return more(count, all);
  };
  return (count) => more(count, []);
}

function open(hub: Hub, path: string, lastId?: string): Promise<Response> {
  const req = request("GET", path);
  if (lastId !== undefined) req.headers.set("last-event-id", lastId);
  return hub.fetch(req);
}

const shape = (frames: readonly Frame[]): string[] =>
  frames.map(({ id, event, data }) =>
    event === "head"
      ? `head ${id}`
      : `${id} ${(data as { kind: string }).kind}`,
  );

test("the stream sends `id: <seq>`, `event: event`, `data: <Event>` per entry and, each time it has sent every event appended so far, `id: <seq>`, `event: head`, `data: <seq>`, the last before it ends with the run [op.operator.stream][hub.stream.head-last][op.operator.stream.http]", async () => {
  const { hub } = memoryHub();
  const runId = await start(hub);
  const response = await open(hub, `/runs/${runId}/stream`);
  expect(response.headers.get("content-type")).toBe("text/event-stream");
  const next = framesOf(response.body!.getReader());
  const caught = await next(2);
  expect(shape(caught)).toEqual(["1 run.started", "head 1"]);
  expect(caught).toEqual([
    { id: "1", event: "event", data: expect.objectContaining({ seq: 1 }) },
    { id: "1", event: "head", data: 1 },
  ]);
  await appendAs(hub, runId, [
    ["checkpoint", { message: "a" }],
    ["checkpoint", { message: "b" }],
  ]);
  expect(shape(await next(4))).toEqual([
    "2 director.resolved",
    "3 checkpoint",
    "4 checkpoint",
    "head 4",
  ]);
  await appendAs(hub, runId, [["run.completed", {}]]);
  expect(shape(await next(3))).toEqual(["5 run.completed", "head 5"]);
});

test("a stream opened with `?from=<seq>` starts at that seq and ends after the run's terminal event, an outcome logged after it not sent; the client's `stream` ends there too [log.read.follow.pages][log.read.follow.ends][hub.stream.from][hub.stream.ends][client.stream.ends][op.operator.stream.http]", async () => {
  const { hub, ports } = memoryHub();
  const client = createHubClient(hub.connect(OPERATOR));
  const runId = await client.start("p");
  await appendAs(hub, runId, [
    ["checkpoint", { message: "a" }],
    ["run.completed", {}],
  ]);
  await appendPastHub(ports, runId, [["checkpoint", { message: "late" }]]);
  const seqs = [];
  for await (const event of client.stream(runId, { from: 3 })) {
    seqs.push(event.seq);
  }
  expect(seqs).toEqual([3, 4]);
});

test("a stream opened with Last-Event-ID resumes after it [op.operator.stream.resume]", async () => {
  const { hub } = memoryHub();
  const runId = await start(hub);
  await appendAs(hub, runId, [
    ["checkpoint", { message: "a" }],
    ["run.completed", {}],
  ]);
  const response = await open(hub, `/runs/${runId}/stream`, "2");
  const frames = await framesOf(response.body!.getReader())(10);
  expect(shape(frames)).toEqual(["3 checkpoint", "4 run.completed", "head 4"]);
});

test("a stream from past the end of a run that has ended sends its `head` and ends [hub.stream.past-end]", async () => {
  const { hub } = memoryHub();
  const runId = await start(hub);
  await appendAs(hub, runId, [["run.completed", {}]]);
  const response = await open(hub, `/runs/${runId}/stream?from=4`);
  const frames = await framesOf(response.body!.getReader())(10);
  expect(shape(frames)).toEqual(["head 3"]);
});

test("a stream opened with no `from` starts at seq 1, sends what the run holds, then waits; once its client has gone away it sends nothing more, and disposing the hub ends the streams it holds open [hub.shape.dispose][hub.stream.ends][hub.stream.from]", async () => {
  const { hub } = memoryHub();
  const runId = await start(hub);
  const path = `/runs/${runId}/stream`;
  const gone = new AbortController();
  const req = request("GET", path, undefined, OPERATOR, gone.signal);
  const left = framesOf((await hub.fetch(req)).body!.getReader());
  expect(shape(await left(2))).toEqual(["1 run.started", "head 1"]);
  gone.abort();
  await appendAs(hub, runId, [["checkpoint", { message: "a" }]]);
  expect(await Promise.race([left(1), Bun.sleep(50)])).toBeUndefined();
  const response = await open(hub, path);
  const reader = response.body!.getReader();
  expect((await framesOf(reader)(4)).at(-1)?.id).toBe("3");
  await hub[Symbol.asyncDispose]();
  expect((await reader.read()).done).toBe(true);
});

test("the client's stream carries on after the last event it had through a hub restart [client.stream.reconnect]", async () => {
  const first = memoryHub();
  let current = first.hub;
  const client = createHubClient({
    endpoint: BASE,
    token: OPERATOR,
    fetch: (url, init) => current.fetch(url, init),
  });
  const runId = await client.start("p");
  const seen: Event[] = [];
  const following = (async () => {
    for await (const event of client.stream(runId)) seen.push(event);
  })();
  await Bun.sleep(20);
  await first.hub[Symbol.asyncDispose]();
  current = memoryHub({ ports: first.ports }).hub;
  await appendAs(current, runId, [
    ["checkpoint", { message: "a" }],
    ["run.completed", {}],
  ]);
  await following;
  expect(seen.map((event) => event.seq)).toEqual([1, 2, 3, 4]);
});

test("the client's stream throws a 4xx, which no retry fixes [client.stream.4xx]", async () => {
  const { hub } = memoryHub();
  const events = createHubClient(hub.connect(OPERATOR)).stream("nobody");
  const reading = (async () => {
    for await (const _ of events) return;
  })();
  await expect(reading).rejects.toThrow("no such run nobody");
});

test("the client's stream carries on when the hub is down as the stream ends [client.stream.reconnect][client.stream.ends]", async () => {
  const first = memoryHub();
  let current: (url: string, init?: RequestInit) => Promise<Response> = (
    url,
    init,
  ) => first.hub.fetch(url, init);
  const client = createHubClient({
    endpoint: BASE,
    token: OPERATOR,
    fetch: (url, init) => current(url, init),
  });
  const runId = await client.start("p");
  const seen: Event[] = [];
  const following = (async () => {
    for await (const event of client.stream(runId)) seen.push(event);
  })();
  await Bun.sleep(20);
  current = () => Promise.reject(new TypeError("fetch failed"));
  await first.hub[Symbol.asyncDispose]();
  await Bun.sleep(100);
  const second = memoryHub({ ports: first.ports }).hub;
  current = (url, init) => second.fetch(url, init);
  await appendAs(second, runId, [["run.completed", {}]]);
  await following;
  expect(seen.map((event) => event.seq)).toEqual([1, 2, 3]);
});

test("following a stream through reconnects leaves no listener behind on the caller's signal", async () => {
  let listening = 0;
  const stop = new AbortController();
  const { signal } = stop;
  const add = signal.addEventListener.bind(signal);
  const remove = signal.removeEventListener.bind(signal);
  signal.addEventListener = (...args: Parameters<typeof add>) => {
    if (args[0] === "abort") listening += 1;
    add(...args);
  };
  signal.removeEventListener = (...args: Parameters<typeof remove>) => {
    if (args[0] === "abort") listening -= 1;
    remove(...args);
  };
  let opened = 0;
  const fourth = Promise.withResolvers<void>();
  const client = createHubClient({
    endpoint: BASE,
    token: OPERATOR,
    fetch: (url) => {
      if (String(url).includes("/stream")) {
        opened += 1;
        if (opened === 4) fourth.resolve();
        return Promise.resolve(new Response("event: ping\ndata: {}\n\n"));
      }
      const report = { status: "running", state: { head: 0 } };
      return Promise.resolve(Response.json(report));
    },
  });
  const following = (async () => {
    for await (const _ of client.stream("r", { signal })) return;
  })();
  await fourth.promise;
  expect(listening).toBeLessThanOrEqual(1);
  stop.abort();
  await following;
});

const ids = (frame: Frame | undefined): string[] =>
  ((frame?.data ?? { runs: [] }) as { runs: { runId: string }[] }).runs.map(
    (run) => run.runId,
  );

test("the feed sends each page of runs that changed as `id: <cursor>`, `event: runs`, `data: <RunsPage>`, and one opened with `after` or `Last-Event-ID` carries on from that cursor [op.operator.feed]", async () => {
  const { hub } = memoryHub();
  const first = await start(hub);
  const response = await open(hub, "/feed");
  const next = framesOf(response.body!.getReader());
  const [caught] = await next(1);
  expect(caught).toMatchObject({ event: "runs", data: { cursor: caught?.id } });
  expect(ids(caught)).toEqual([first]);
  const second = await start(hub);
  const [changed] = await next(1);
  expect(ids(changed)).toEqual([second]);
  const cursor = caught?.id ?? "";
  const resumed = await Promise.all(
    [
      open(hub, `/feed?after=${encodeURIComponent(cursor)}`),
      open(hub, "/feed", cursor),
    ].map(async (opened) => framesOf((await opened).body!.getReader())(1)),
  );
  expect(resumed.map(([frame]) => ids(frame))).toEqual([[second], [second]]);
  await hub[Symbol.asyncDispose]();
});

// Each frame's event and the runs of its page, with how far each has gone.
const rows = (frames: readonly Frame[]): unknown[] =>
  frames.map(({ event, data }) => [
    event,
    (data as RunsPage).runs.map((row) => [row.runId, row.head]),
  ]);

test("`GET /feed` answers 200 an SSE stream: one `runs` frame per `RunsPage` of the runs so far, then it waits and sends the next page of runs that changed, for as long as the client stays [op.operator.feed.http][hub.feed.waits]", async () => {
  const { hub } = memoryHub();
  const first = await start(hub);
  const leaving = new AbortController();
  const response = await hub.fetch(
    request("GET", "/feed", undefined, OPERATOR, leaving.signal),
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/event-stream");
  const next = framesOf(response.body!.getReader());
  expect(rows(await next(1))).toEqual([["runs", [[first, 1]]]]);
  const second = await start(hub);
  expect(rows(await next(1))).toEqual([["runs", [[second, 1]]]]);
  await appendAs(hub, first, [["checkpoint", { message: "a" }]]);
  expect(rows(await next(1))).toEqual([["runs", [[first, 3]]]]);
  leaving.abort();
});
