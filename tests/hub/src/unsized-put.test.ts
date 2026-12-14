// A put that states no size (rules `port.blobs.*`), over a raw socket so the
// body is sent chunked and can be cut: the hub counts the bytes as they
// come, keeps them only once the last chunk came, and cuts them off past
// `maxBlobBytes` before the store keeps any.

import { expect, test } from "bun:test";
import { createHubClient } from "@corbits-experimental/core-client";
import {
  bytes,
  readAll,
  type BlobDescriptor,
  BlobTooLargeError,
  createBlobsMemory,
  type Blobs,
} from "@corbits-experimental/core-protocol";
import {
  BASE,
  memoryHub,
  memoryPorts,
  OPERATOR,
  served,
  start,
} from "./index.ts";

// A memory store that tells how each put ended: its answer, or that it kept
// nothing.
function watched(): { blobs: Blobs; puts: Promise<string>[] } {
  const store = createBlobsMemory();
  const puts: Promise<string>[] = [];
  const blobs: Blobs = {
    ...store,
    put: (req, signal) => {
      const put = store.put(req, signal);
      puts.push(
        put.then(
          ({ blob }) => blob,
          (error: unknown) =>
            error instanceof BlobTooLargeError
              ? "kept nothing: BlobTooLargeError"
              : "kept nothing",
        ),
      );
      return put;
    },
  };
  return { blobs, puts };
}

// Sends a chunked `PUT /runs/:id/blobs` to `url`, the pieces as chunks, and
// the last chunk only when `ended`; answers what came back, or "" when the
// socket was closed first.
async function chunked(
  url: string,
  runId: string,
  pieces: readonly string[],
  ended: boolean,
): Promise<string> {
  const { hostname, port } = new URL(url);
  let answer = "";
  const { promise: closed, resolve } = Promise.withResolvers<void>();
  const socket = await Bun.connect({
    hostname,
    port: Number(port),
    socket: {
      data: (_, data) => {
        answer += new TextDecoder().decode(data);
      },
      close: () => {
        resolve();
      },
    },
  });
  const head = [
    `PUT /runs/${runId}/blobs HTTP/1.1`,
    `host: ${hostname}`,
    `authorization: Bearer ${OPERATOR}`,
    "content-type: audio/wav",
    "transfer-encoding: chunked",
    "connection: close",
  ];
  socket.write(`${head.join("\r\n")}\r\n\r\n`);
  for (const piece of pieces) {
    socket.write(`${piece.length.toString(16)}\r\n${piece}\r\n`);
  }
  if (ended) socket.write("0\r\n\r\n");
  else socket.end();
  await closed;
  return answer;
}

// How each put ended, once one began: a cut request reaches the store a
// moment after its socket closes.
async function settledPuts(puts: Promise<string>[]): Promise<string[]> {
  if (puts.length > 0) return Promise.all(puts);
  await Bun.sleep(1);
  return settledPuts(puts);
}

const bodyOf = (answer: string): unknown =>
  JSON.parse(answer.slice(answer.indexOf("\r\n\r\n") + 4));

test("`PUT /runs/:id/blobs` takes the raw bytes with their media type as `Content-Type`, sent chunked and counted as they come or their size stated as `Content-Length`, and answers 201 the `BlobDescriptor` naming them, its size the bytes counted, the run holding that many [hub.bytes.put][blob.bytes.put-first.http]", async () => {
  const { blobs } = watched();
  const { hub } = memoryHub({ ports: { ...memoryPorts(), blobs } });
  const server = served(hub);
  try {
    const runId = await start(hub);
    const answer = await chunked(server.url, runId, ["rec", "ording"], true);
    expect(answer.startsWith("HTTP/1.1 201")).toBe(true);
    const descriptor = bodyOf(answer) as BlobDescriptor;
    expect(descriptor).toMatchObject({ mediaType: "audio/wav", size: 9 });
    const ids = [descriptor.blob];
    expect(await blobs.stat({ runId, ids })).toEqual([9]);
    const sized = await fetch(`${server.url}/runs/${runId}/blobs`, {
      method: "PUT",
      headers: {
        authorization: `Bearer ${OPERATOR}`,
        "content-type": "audio/wav",
        "content-length": "9",
      },
      body: "recording",
    });
    expect(sized.status).toBe(201);
    expect(await sized.json()).toMatchObject({
      blob: expect.stringMatching(/^sha256-[0-9a-f]{64}$/u),
      mediaType: "audio/wav",
      size: 9,
    });
  } finally {
    await server.stop();
  }
});

test("a chunked put cut before its last chunk keeps nothing [port.blobs.put.errored][port.blobs.put.ended.http]", async () => {
  const { blobs, puts } = watched();
  const { hub } = memoryHub({ ports: { ...memoryPorts(), blobs } });
  const server = served(hub);
  try {
    const runId = await start(hub);
    await chunked(server.url, runId, ["rec", "ord"], false);
    expect(await settledPuts(puts)).toEqual(["kept nothing"]);
  } finally {
    await server.stop();
  }
});

test("a put stating no size reaches the store through `capped(bytes, maxBlobBytes)`: past the maximum the store's put fails with a BlobTooLargeError and keeps nothing, and the put is refused 413 [port.blobs.max.unstated][op.bytes.refused.counted-over.http]", async () => {
  const { blobs, puts } = watched();
  const ports = { ...memoryPorts(), blobs };
  const { hub } = memoryHub({ ports, maxBlobBytes: 8 });
  const server = served(hub);
  try {
    const runId = await start(hub);
    const answer = await chunked(server.url, runId, ["rec", "ording"], true);
    expect(answer.startsWith("HTTP/1.1 413")).toBe(true);
    expect(await Promise.all(puts)).toEqual([
      "kept nothing: BlobTooLargeError",
    ]);
  } finally {
    await server.stop();
  }
});

test("a client handed bytes as a stream puts them before it starts the run, with no `Content-Length`, so chunked, and the descriptor states the size the hub counted [blob.bytes.put-first][hub.bytes.door][hub.bytes.client-stream][blob.bytes.put-first.http]", async () => {
  const { hub } = memoryHub();
  const sent: string[] = [];
  const client = createHubClient({
    endpoint: BASE,
    token: OPERATOR,
    fetch: (url, init) => {
      const size = new Headers(init?.headers).get("content-length");
      sent.push(`${init?.method ?? "GET"} ${size ?? "no size"}`);
      return hub.fetch(url, init);
    },
  });
  const recording = new ReadableStream<Uint8Array>({
    start: (controller) => {
      controller.enqueue(new Uint8Array(600).fill(1));
      controller.enqueue(new Uint8Array(400).fill(2));
      controller.close();
    },
  });
  const audio = { kind: "blob", ...bytes(recording, "audio/wav") };
  const runId = await client.start("p", { input: { audio } });
  expect(sent[0]).toBe("PUT no size");
  expect(sent[1]?.startsWith("POST")).toBe(true);
  const [started] = await client.events(runId);
  const data = started?.data as { trigger: { payload: { audio: unknown } } };
  const named = data.trigger.payload.audio as BlobDescriptor;
  expect(named).toMatchObject({ mediaType: "audio/wav", size: 1000 });
  const read = await readAll(await client.bytes(runId).open(named));
  expect(read.slice(598, 602)).toEqual(Uint8Array.of(1, 1, 2, 2));
});
