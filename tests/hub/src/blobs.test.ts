// A hub's blob store as clients reach it and as HTTP states sizes: an
// operator's bytes put and read raw by range, the sizes a put states, an
// executor's blob calls, and erasing and deleting an ended run. What the
// routes answer by status and code is data (conformance hub/http-blobs.jsonl).

import { expect, test } from "bun:test";
import { createHubClient } from "@corbits-experimental/core-client";
import {
  bytes,
  createBlobsMemory,
  createRemotePorts,
  MAX_BLOB_BYTES,
  readAll,
  RunClosedError,
  type BlobDescriptor,
  type RemoteError,
} from "@corbits-experimental/core-protocol";
import {
  acquire,
  appendAs,
  BASE,
  call,
  EXECUTOR,
  memoryHub,
  memoryPorts,
  OPERATOR,
  start,
} from "./index.ts";

const big = (length: number): string => "x".repeat(length);

test("`?stored` answers the events as the log holds them: a run's large input is read whole and stored named; erased, its log stays and its content goes, its `values.erased` naming the operator who erased it as `principal`; deleted, it is gone [hub.auth.operator.recorded][erase.record.append][op.operator.stored][op.operator.stored.http][op.erase-request.http]", async () => {
  const { hub, ports } = memoryHub({ spill: {} });
  const client = createHubClient(hub.connect(OPERATOR));
  const runId = await client.start("p", { input: big(20_000) });
  const stored = await client.events(runId, { stored: true });
  expect(stored).toEqual(await ports.logStore.read({ runId }));
  expect(stored[0]?.blobs?.length).toBe(1);
  expect(JSON.stringify(stored)).not.toContain(big(20_000));
  expect(JSON.stringify(await client.events(runId))).toContain(big(20_000));

  await expect(client.erase(runId)).rejects.toMatchObject({ status: 409 });
  await appendAs(hub, runId, [["run.completed", {}]]);
  await client.erase(runId);
  expect(await client.events(runId, { stored: true })).toEqual([
    ...stored,
    expect.objectContaining({ kind: "director.resolved" }),
    expect.objectContaining({ kind: "run.completed" }),
    expect.objectContaining({
      kind: "values.erased",
      data: { principal: "operator" },
    }),
  ]);
  expect(JSON.stringify(await client.events(runId))).not.toContain("xxx");

  await client.delete(runId);
  await expect(client.state(runId)).rejects.toMatchObject({ status: 404 });
});

const png = Uint8Array.from({ length: 1000 }, (_, i) => i % 251);

// `PUT /runs/:id/blobs` as an operator sends it: the size before the bytes.
const put = (path: string, body: Uint8Array, type = "image/png") =>
  new Request(`${BASE}${path}`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${OPERATOR}`,
      "content-type": type,
      "content-length": String(body.length),
    },
    body,
  });

test("an operator puts bytes into a run before it starts, the run names them, and a range of them reads back raw with its whole size as `Corbits-Blob-Size`, `X-Content-Type-Options: nosniff` and `Cache-Control: no-store`; a blob the run does not hold is 404 `no such blob` [port.blobs.raw][hub.bytes.get][port.blobs.get.range.http][wire.http.range.http][wire.http.range.http][wire.http.bytes.headers.http][op.bytes.refused.no-such-blob.http]", async () => {
  const { hub } = memoryHub();
  const client = createHubClient(hub.connect(OPERATOR));
  const image = {
    type: "image",
    source: { kind: "blob", ...bytes(png, "image/png") },
  };
  const runId = await client.start("p", { input: { image } });
  const [started] = await client.events(runId);
  const data = started?.data as { trigger: { payload: { image: unknown } } };
  const { kind, ...named } = (data.trigger.payload.image as typeof image)
    .source as BlobDescriptor & { kind: string };
  expect({ kind, ...named }).toMatchObject({
    kind: "blob",
    mediaType: "image/png",
    size: 1000,
  });
  expect(started?.blobs).toEqual([{ path: "/trigger/payload", ...named }]);
  const range = { offset: 990, length: 100 };
  const read = await client.bytes(runId).open(named, range);
  expect(await readAll(read)).toEqual(png.slice(990));
  const path = `/runs/${runId}/blobs/${named.blob}?offset=10&length=5`;
  const raw = await hub.fetch(
    new Request(`${BASE}${path}`, {
      headers: { authorization: `Bearer ${OPERATOR}` },
    }),
  );
  expect(raw.headers.get("corbits-blob-size")).toBe("1000");
  expect(raw.headers.get("x-content-type-options")).toBe("nosniff");
  expect(raw.headers.get("cache-control")).toBe("no-store");
  expect(new Uint8Array(await raw.arrayBuffer())).toEqual(png.slice(10, 15));
  const other = await start(hub);
  const unheld = await call(hub, "GET", `/runs/${other}/blobs/${named.blob}`);
  expect(unheld).toMatchObject({
    status: 404,
    body: { error: "no such blob" },
  });
});

test("a put that states its size: one over maxBlobBytes is refused 413 unread, one whose bytes are not that size 400, one with no media type 400 [port.blobs.max.stated][hub.bytes.put.media-type][op.bytes.refused.stated-over.http]", async () => {
  const { hub } = memoryHub();
  const runId = await start(hub);
  const path = `/runs/${runId}/blobs`;
  const { hub: small } = memoryHub({ maxBlobBytes: 10 });
  const over = put(`/runs/${await start(small)}/blobs`, png);
  expect((await small.fetch(over)).status).toBe(413);
  const short = put(path, png);
  short.headers.set("content-length", "2000");
  const statuses = [
    (await hub.fetch(short)).status,
    (await hub.fetch(put(path, png, "not a type"))).status,
  ];
  expect(statuses).toEqual([400, 400]);
});

test("a node told no maxBlobBytes takes MAX_BLOB_BYTES, 64 MiB (67,108,864 bytes): a put stating one byte more is refused 413 as too large, and one stating exactly that is not, refused 400 only because its bytes are not that size [port.blobs.max]", async () => {
  const { hub } = memoryHub();
  const path = `/runs/${await start(hub)}/blobs`;
  expect(MAX_BLOB_BYTES).toBe(67_108_864);
  const stating = (size: number): Request => {
    const request = put(path, png);
    request.headers.set("content-length", String(size));
    return request;
  };
  const statuses = [
    (await hub.fetch(stating(MAX_BLOB_BYTES + 1))).status,
    (await hub.fetch(stating(MAX_BLOB_BYTES))).status,
  ];
  expect(statuses).toEqual([413, 400]);
});

const body = (data: Uint8Array) => new Blob([data]).stream();
const refusal = (answer: Promise<unknown>) =>
  answer.then(
    () => "answered",
    ({ status, problem }: RemoteError) => [status, problem?.error],
  );

test("an executor's blob calls are refused: a put stating more than maxBlobBytes 413, one stating no size 413 once its bytes pass it, one whose bytes are not the size stated 400, and a get of a blob the run does not hold 404 `no such blob` [op.bytes.refused#stated-over][op.bytes.refused#counted-over][op.bytes.refused#size-mismatch][op.bytes.refused#no-such-blob]", async () => {
  const { hub } = memoryHub({ maxBlobBytes: 100 });
  const runId = await start(hub);
  await acquire(hub, runId);
  const { blobs } = createRemotePorts(hub.connect(EXECUTOR));
  const absent = `sha256-${"0".repeat(64)}`;
  const refusals = [
    await refusal(blobs.put({ runId, size: 1000, bytes: body(png) })),
    await refusal(blobs.put({ runId, bytes: body(png) })),
    await refusal(blobs.put({ runId, size: 50, bytes: body(png.slice(0, 9)) })),
  ];
  expect(refusals.map((answer) => answer[0])).toEqual([413, 413, 400]);
  const get = { runId, blob: absent };
  const got = await call(hub, "POST", "/ports/blobs/get", get, EXECUTOR);
  expect(got).toMatchObject({ status: 404, body: { error: "no such blob" } });
});

// How a hub given `maxBlobBytes`, or none, answers a put of 1000 bytes that
// states one byte more than MAX_BLOB_BYTES.
async function statedOver(maxBlobBytes?: number): Promise<number> {
  const given = maxBlobBytes === undefined ? {} : { maxBlobBytes };
  const { hub } = memoryHub(given);
  const over = put(`/runs/${await start(hub)}/blobs`, png);
  over.headers.set("content-length", String(MAX_BLOB_BYTES + 1));
  return (await hub.fetch(over)).status;
}

test("a blob's bytes are bounded by `maxBlobBytes`, 64 MiB unless given, and not by the 64 MiB a request body may be: a put stating one byte more is refused 413 unread by a hub given none, and read by a hub given twice as much [hub.shape.ports.blobs][hub.door.body-max]", async () => {
  expect(MAX_BLOB_BYTES).toBe(64 * 1024 * 1024);
  // Read, the 1000 bytes sent are not the size stated: 400, not 413.
  expect([await statedOver(), await statedOver(2 * MAX_BLOB_BYTES)]).toEqual([
    413, 400,
  ]);
});

test("an executor's put to a run erased whole is refused by the closed blob store: 409 `run closed` on the wire, `RunClosedError` from the remote port, code `run-closed`, keeping nothing [port.blobs.close.put][erase.run.closed][op.problem-of]", async () => {
  const stored = createBlobsMemory();
  const { hub } = memoryHub({ ports: { ...memoryPorts(), blobs: stored } });
  const client = createHubClient(hub.connect(OPERATOR));
  const runId = await start(hub);
  await appendAs(hub, runId, [["run.completed", {}]]);
  await client.erase(runId);
  await acquire(hub, runId);
  const { blobs } = createRemotePorts(hub.connect(EXECUTOR));
  const putting = blobs.put({ runId, size: 9, bytes: body(png.slice(0, 9)) });
  const refused = await putting.then(
    () => null,
    (error: unknown) => error,
  );
  expect(refused).toBeInstanceOf(RunClosedError);
  expect((refused as RunClosedError).failure.code).toBe("run-closed");
  const again = blobs.put({ runId, size: 9, bytes: body(png.slice(0, 9)) });
  await expect(again).rejects.toBeInstanceOf(RunClosedError);
  await expect(
    stored.put({ runId, size: 9, bytes: body(png.slice(0, 9)) }),
  ).rejects.toBeInstanceOf(RunClosedError);
});
