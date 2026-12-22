// HTTP connection reuse (rules `wire.http.*`), on a real TCP socket to a served
// hub: one connection carries binding and operator calls in turn, under
// whichever credential each presents, and every answer ends by its framing.

import { expect, test } from "bun:test";
import { createConnection, type Socket } from "node:net";
import { createHubClient } from "@corbits-experimental/core-client";
import { bytes } from "@corbits-experimental/core-protocol";
import { EXECUTOR, memoryHub, OPERATOR, served } from "./index.ts";

// One answer as a raw HTTP/1.1 client reads it, and how it was delimited.
interface Answer {
  readonly status: number;
  readonly framing: "content-length" | "chunked" | "none";
  readonly body: Uint8Array;
}

interface Wire {
  send(head: string, body?: Uint8Array): void;
  // The next answer, or undefined when the connection closed before it.
  answer(): Promise<Answer | undefined>;
  closed(): boolean;
  close(): void;
}

const decoder = new TextDecoder();

function connected(url: string): Promise<Socket> {
  const { hostname, port } = new URL(url);
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: hostname, port: Number(port) });
    socket.once("connect", () => {
      resolve(socket);
    });
    socket.once("error", reject);
  });
}

// What a socket delivered so far, read a line or a count of bytes at a time.
function reading(socket: Socket) {
  let buffer = new Uint8Array(0);
  let closed = false;
  let wake: (() => void) | undefined;
  socket.on("data", (chunk: Buffer) => {
    buffer = new Uint8Array([...buffer, ...chunk]);
    wake?.();
  });
  socket.on("close", () => {
    closed = true;
    wake?.();
  });
  socket.on("error", () => {});
  const arrival = (): Promise<void> =>
    new Promise((resolve) => {
      wake = resolve;
    });
  const take = async (n: number): Promise<Uint8Array | undefined> => {
    if (buffer.length >= n) {
      const taken = buffer.slice(0, n);
      buffer = buffer.slice(n);
      return taken;
    }
    if (closed) return undefined;
    await arrival();
    return take(n);
  };
  const line = async (): Promise<string | undefined> => {
    const at = buffer.findIndex((b, i) => b === 13 && buffer[i + 1] === 10);
    if (at !== -1) return decoder.decode(await take(at + 2)).slice(0, -2);
    if (closed) return undefined;
    await arrival();
    return line();
  };
  return { take, line, closed: () => closed };
}

type Reading = ReturnType<typeof reading>;

async function headers(
  from: Reading,
  found = new Map<string, string>(),
): Promise<Map<string, string> | undefined> {
  const line = await from.line();
  if (line === undefined) return undefined;
  if (line === "") return found;
  const colon = line.indexOf(":");
  found.set(line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim());
  return headers(from, found);
}

async function chunks(
  from: Reading,
  parts: Uint8Array[] = [],
): Promise<Uint8Array | undefined> {
  const size = Number.parseInt((await from.line()) ?? "", 16);
  if (!Number.isSafeInteger(size)) return undefined;
  const part = await from.take(size + 2);
  if (part === undefined) return undefined;
  if (size > 0) return chunks(from, [...parts, part.subarray(0, size)]);
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}

async function answerOn(from: Reading): Promise<Answer | undefined> {
  const status = await from.line();
  const head = await headers(from);
  if (status === undefined || head === undefined) return undefined;
  const code = Number(status.split(" ")[1]);
  if (head.get("transfer-encoding")?.includes("chunked")) {
    const body = await chunks(from);
    return body && { status: code, framing: "chunked", body };
  }
  const length = head.get("content-length");
  if (length !== undefined) {
    const body = await from.take(Number(length));
    return body && { status: code, framing: "content-length", body };
  }
  // An answer that would end only by the connection closing is no answer
  // of a kept connection: only one that can have no body comes without.
  expect([204, 304]).toContain(code);
  return { status: code, framing: "none", body: new Uint8Array(0) };
}

async function wire(url: string): Promise<Wire> {
  const socket = await connected(url);
  const from = reading(socket);
  return {
    send: (head, body) => {
      socket.write(head);
      if (body !== undefined) socket.write(body);
    },
    answer: () => answerOn(from),
    closed: from.closed,
    close: () => socket.destroy(),
  };
}

const requestHead = (
  method: string,
  path: string,
  token: string,
  fields: Record<string, string> = {},
): string =>
  [
    `${method} ${path} HTTP/1.1`,
    "Host: hub",
    `Authorization: Bearer ${token}`,
    ...Object.entries(fields).map(([key, value]) => `${key}: ${value}`),
    "",
    "",
  ].join("\r\n");

const jsonCall = (
  path: string,
  token: string,
  value: unknown,
): [string, Uint8Array] => {
  const body = new TextEncoder().encode(JSON.stringify(value));
  const head = requestHead("POST", path, token, {
    "Content-Type": "application/json",
    "Content-Length": String(body.length),
  });
  return [head, body];
};

const parsed = (answer: Answer | undefined): unknown =>
  JSON.parse(decoder.decode(answer?.body));

const IMAGE = new Uint8Array(100_000).map((_, i) => i % 251);

// Binding, blob and operator calls, a 404 and a refused put, in turn on
// one connection; the credentials alternate and each call is judged on
// its own.
async function inTurn(
  on: Wire,
  runId: string,
  blob: string,
): Promise<(number | undefined)[]> {
  const statuses: (number | undefined)[] = [];
  const next = async (head: string, body?: Uint8Array): Promise<Answer> => {
    on.send(head, body);
    const answer = await on.answer();
    statuses.push(answer?.status);
    if (answer === undefined) throw new Error("the connection closed");
    return answer;
  };
  const head = jsonCall("/ports/log-store/head", EXECUTOR, { runId });
  expect(parsed(await next(...head))).toBe(1);
  const range = `/runs/${runId}/blobs/${blob}?offset=1000&length=16384`;
  const ranged = await next(requestHead("GET", range, OPERATOR));
  expect(ranged.body).toEqual(IMAGE.subarray(1000, 17_384));
  await next(requestHead("GET", `/runs/${runId}`, EXECUTOR));
  const state = await next(requestHead("GET", `/runs/${runId}`, OPERATOR));
  expect(parsed(state)).toMatchObject({ runId });
  await next(...jsonCall("/ports/log-store/nothing", EXECUTOR, { runId }));
  // Refused before its body is read, the body sent whole behind it.
  const unread = new Uint8Array(200_000).fill(9);
  const put = requestHead("PUT", `/runs/${runId}/blobs`, OPERATOR, {
    "Content-Type": "not a media type",
    "Content-Length": String(unread.length),
  });
  await next(put, unread);
  return statuses;
}

test("one HTTP connection carries binding and operator calls in turn under alternating credentials, each judged on its own, each answer delimited by Content-Length or chunked coding and never by the connection closing [wire.http.connection.calls][wire.http.connection.delimited][wire.credential.every-call]", async () => {
  const { hub } = memoryHub({ spill: {} });
  const server = served(hub);
  const operator = createHubClient(hub.connect(OPERATOR));
  const runId = await operator.start("p", {
    input: { image: bytes(IMAGE, "image/png") },
  });
  const [started] = await operator.events(runId, { stored: true });
  const blob = started?.blobs?.find((e) => e.mediaType)?.blob ?? "";
  const first = await wire(server.url);
  let second: Wire | undefined;
  try {
    expect(await inTurn(first, runId, blob)).toEqual([
      200, 200, 403, 200, 404, 400,
    ]);
    // After the refused put: answered on this connection, or the
    // connection closed and the call made again on another, never a reply
    // read as another call's.
    const head = jsonCall("/ports/log-store/head", EXECUTOR, { runId });
    first.send(...head);
    let after = await first.answer();
    if (after === undefined) {
      expect(first.closed()).toBe(true);
      second = await wire(server.url);
      second.send(...head);
      after = await second.answer();
    }
    expect([after?.status, parsed(after)]).toEqual([200, 1]);
  } finally {
    first.close();
    second?.close();
    await server.stop();
    await hub[Symbol.asyncDispose]();
  }
});
