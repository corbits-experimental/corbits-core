// One TCP connection to a hub, held by a conversation: requests written on
// it as they stand, a head whose body never follows among them, and each
// answer read by its own framing, so a row shows where an answer ends and
// that the connection outlives it.

import { createConnection, type Socket } from "node:net";

export interface Answered {
  readonly status: number;
  // How the answer says where it ends; `none` for one that has no body.
  readonly framing: "content-length" | "chunked" | "none" | "undelimited";
  readonly headers: Readonly<Record<string, string>>;
  readonly text: string;
}

export interface Connection {
  send(text: string): void;
  // The next answer, or null when the connection closed before it.
  answer(): Promise<Answered | null>;
  close(): void;
}

const decoder = new TextDecoder();

function connected(base: string): Promise<Socket> {
  const { hostname, port } = new URL(base);
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: hostname, port: Number(port) });
    socket.once("connect", () => {
      resolve(socket);
    });
    socket.once("error", reject);
  });
}

interface Reading {
  take(n: number): Promise<Uint8Array | undefined>;
  line(): Promise<string | undefined>;
}

// What the socket delivered so far, a line or a count of bytes at a time;
// undefined once it closed short of them.
function reading(socket: Socket): Reading {
  let buffer = new Uint8Array(0);
  let closed = false;
  let wake: (() => void) | undefined;
  socket.on("data", (chunk: Buffer) => {
    const all = new Uint8Array(buffer.length + chunk.length);
    all.set(buffer);
    all.set(chunk, buffer.length);
    buffer = all;
    wake?.();
  });
  socket.on("close", () => {
    closed = true;
    wake?.();
  });
  // A reset shows as the close that follows it.
  socket.on("error", () => {});
  const until = async (length: () => number): Promise<number | undefined> => {
    const found = length();
    if (found >= 0 && buffer.length >= found) return found;
    if (closed) return undefined;
    await new Promise<void>((resolve) => {
      wake = resolve;
    });
    return until(length);
  };
  const cut = (n: number): Uint8Array => {
    const taken = buffer.slice(0, n);
    buffer = buffer.slice(n);
    return taken;
  };
  return {
    take: async (n) =>
      (await until(() => n)) === undefined ? undefined : cut(n),
    line: async () => {
      const end = await until(() => {
        const at = buffer.findIndex((b, i) => b === 13 && buffer[i + 1] === 10);
        return at === -1 ? -1 : at + 2;
      });
      return end === undefined ? undefined : decoder.decode(cut(end)).trimEnd();
    },
  };
}

async function headersOf(
  from: Reading,
  found: Record<string, string> = {},
): Promise<Record<string, string>> {
  const line = await from.line();
  if (line === undefined || line === "") return found;
  const colon = line.indexOf(":");
  found[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1).trim();
  return headersOf(from, found);
}

async function chunksOf(from: Reading, text = ""): Promise<string> {
  const size = Number.parseInt((await from.line()) ?? "0", 16);
  const part = await from.take(size + 2);
  if (part === undefined || size === 0) return text;
  return chunksOf(from, text + decoder.decode(part.subarray(0, size)));
}

async function answerOn(from: Reading): Promise<Answered | null> {
  const first = await from.line();
  if (first === undefined) return null;
  const status = Number(first.split(" ")[1]);
  const headers = await headersOf(from);
  if (headers["transfer-encoding"]?.includes("chunked")) {
    return { status, framing: "chunked", headers, text: await chunksOf(from) };
  }
  const length = headers["content-length"];
  if (length !== undefined) {
    const body = await from.take(Number(length));
    const text = decoder.decode(body);
    return { status, framing: "content-length", headers, text };
  }
  const framing = [204, 304].includes(status) ? "none" : "undelimited";
  return { status, framing, headers, text: "" };
}

export async function connect(base: string): Promise<Connection> {
  const socket = await connected(base);
  const from = reading(socket);
  return {
    send: (text) => {
      socket.write(text);
    },
    answer: () => answerOn(from),
    close: () => {
      socket.destroy();
    },
  };
}
