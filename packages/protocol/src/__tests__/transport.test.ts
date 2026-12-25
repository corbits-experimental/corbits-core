import { expect, test } from "bun:test";
import { jsonCodec } from "../internal/codec/json.ts";
import { endpointRefusal } from "../internal/transport/endpoint.ts";
import { createClientTransportHttp } from "../internal/transport/http.ts";
import { createRemotePorts } from "../internal/transport/remote.ts";
import {
  sendBytes,
  type FrameSocket,
} from "../internal/transport/send-bytes.ts";

const CANARY = "canary-credential-7f3a";

test("an endpoint the rule refuses makes no client, before any call, and the message of its userinfo refusal does not repeat the credential in it [wire.endpoint.judged][wire.endpoint.userinfo.message]", () => {
  const endpoint = `https://${CANARY}@hub.example`;
  expect(() => createRemotePorts({ endpoint, token: CANARY })).toThrow();
  expect(endpointRefusal(endpoint)?.message).not.toContain(CANARY);
});

test("a loopback endpoint is dialed directly, never through the proxy the environment names [wire.endpoint.loopback.direct]", async () => {
  let proxied = false;
  const proxy = Bun.serve({
    port: 0,
    fetch: () => {
      proxied = true;
      return new Response(null, { status: 502 });
    },
  });
  const node = Bun.serve({
    port: 0,
    fetch: () => Response.json(0),
  });
  const saved = process.env["HTTP_PROXY"];
  process.env["HTTP_PROXY"] = `http://127.0.0.1:${String(proxy.port)}`;
  try {
    await using transport = createClientTransportHttp({
      endpoint: `http://127.0.0.1:${String(node.port)}`,
    });
    const answer = await transport.call(
      {
        operation: "log-store.head",
        mediaType: jsonCodec.mediaType,
        body: jsonCodec.encode({ runId: "r" }),
      },
      CANARY,
    );
    expect(answer.status).toBe(200);
    expect(proxied).toBe(false);
  } finally {
    if (saved === undefined) delete process.env["HTTP_PROXY"];
    else process.env["HTTP_PROXY"] = saved;
    await proxy.stop(true);
    await node.stop(true);
  }
});

test("sendBytes sends no data frame while the socket holds more than a frame unsent, and goes on as it drains [wire.ws.bytes.backpressure]", async () => {
  let unsent = 0;
  let reading = false;
  const waiting: (() => void)[] = [];
  const wake = (): void => {
    unsent = 0;
    for (const resolve of waiting.splice(0)) resolve();
  };
  const sent: number[] = [];
  const socket: FrameSocket = {
    send: (data) => {
      sent.push(data.length);
      unsent += data.length;
    },
    buffered: () => unsent,
    drain: () =>
      new Promise((resolve) => {
        waiting.push(resolve);
        if (reading) wake();
      }),
  };
  const bytes = new ReadableStream<Uint8Array>({
    start: (controller) => {
      controller.enqueue(new Uint8Array(4 * 65_536));
      controller.close();
    },
  });
  const sending = sendBytes(socket, 1, bytes);
  await Bun.sleep(10);
  expect(sent).toEqual([65_541]);
  reading = true;
  wake();
  await sending;
  expect(sent).toEqual([65_541, 65_541, 65_541, 65_541, 5]);
});

test("a call answered 499 rejects with an `AbortError` [op.remote-error.abort]", async () => {
  await using remote = createRemotePorts({
    endpoint: "http://127.0.0.1:9",
    token: CANARY,
    fetch: () => Promise.resolve(new Response(null, { status: 499 })),
  });
  const error: unknown = await remote.logStore
    .head({ runId: "r" })
    .catch((thrown: unknown) => thrown);
  expect(error).toMatchObject({ name: "AbortError" });
});
