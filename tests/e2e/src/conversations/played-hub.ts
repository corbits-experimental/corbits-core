// A hub a row plays for the client under test: it answers each operation as
// told and records every call, over HTTP or the WebSocket binding, with the
// connection it came on.

import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { Queue, within } from "./calls.ts";

export interface Reply {
  readonly status?: number;
  readonly body?: unknown;
  // The connection closes in place of an answer, or once it was sent.
  readonly closes?: "unanswered" | "after";
}

export interface HeardCall {
  readonly operation: string;
  readonly connection: number;
  readonly token: string;
  readonly body: unknown;
}

// The n-th call of an operation is answered by its n-th reply, and one past
// the last is held open.
export type Script = Readonly<Record<string, readonly Reply[]>>;

export interface PlayedHub {
  readonly endpoint: string;
  heard(count: number): Promise<readonly HeardCall[]>;
  // Once a connection the hub closed is closed at the client's end too.
  hungUp(): Promise<void>;
  close(): Promise<void>;
}

export class Heard {
  readonly calls: HeardCall[] = [];
  private readonly counts = new Map<string, number>();
  private woken = Promise.withResolvers<void>();

  constructor(private readonly script: Script) {}

  next(call: HeardCall): Reply | undefined {
    this.calls.push(call);
    this.woken.resolve();
    this.woken = Promise.withResolvers<void>();
    const n = this.counts.get(call.operation) ?? 0;
    this.counts.set(call.operation, n + 1);
    return this.script[call.operation]?.[n];
  }

  async count(count: number): Promise<readonly HeardCall[]> {
    if (this.calls.length >= count) return [...this.calls];
    await within(`call ${String(count)}`, this.woken.promise);
    return this.count(count);
  }
}

async function bodyOf(request: IncomingMessage): Promise<string> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of request) chunks.push(chunk as Uint8Array);
  return Buffer.concat(chunks).toString();
}

// `/ports/log-store/read` is `log-store.read`, `/work/claim` `work.claim`.
const operationOf = (url = ""): string =>
  url.replace(/^\/(?:ports\/)?/u, "").replaceAll("/", ".");

export async function playHttp(script: Script): Promise<PlayedHub> {
  const heard = new Heard(script);
  const connections = new Map<Socket, number>();
  const server = createServer((request, response) => {
    void bodyOf(request).then((text) => {
      const reply = heard.next({
        operation: operationOf(request.url),
        connection: connections.get(request.socket) ?? 0,
        token: (request.headers.authorization ?? "").replace("Bearer ", ""),
        body: text === "" ? null : JSON.parse(text),
      });
      if (reply === undefined) return;
      if (reply.closes === "unanswered") {
        request.socket.destroy();
        return;
      }
      if (reply.closes === "after") response.shouldKeepAlive = false;
      response.writeHead(reply.status ?? 200, {
        "content-type": "application/json",
      });
      response.end(JSON.stringify(reply.body ?? null));
    });
  });
  const hungUp = new Queue<void>();
  server.on("connection", (socket: Socket) => {
    connections.set(socket, connections.size + 1);
    socket.on("close", () => {
      hungUp.put();
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    endpoint: `http://127.0.0.1:${String(port)}`,
    heard: (count) => heard.count(count),
    hungUp: () => hungUp.take("the end of a connection"),
    close: () => {
      for (const socket of connections.keys()) socket.destroy();
      server.close();
      return Promise.resolve();
    },
  };
}
