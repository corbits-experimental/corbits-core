// What a hub conversation holds open across its steps, by name: event
// streams, TCP connections and WebSockets. Its calls:
//
//   stream-open   {stream, ...request}  opens it: {status, headers}
//   stream-read   {stream, count}       {frames, ended}, waiting for `count`
//   stream-close  {stream}              the client goes away
//   connect       {connection, via?}    a TCP connection to the hub
//   send          {connection, ...request, headers?, text?}
//                 a request written on it: its head, `Authorization` as
//                 `as` or `token` says, and `text` as its body, so a head
//                 may state a size its body never reaches
//   answer        {connection}          the next answer on it, by its own
//                                       framing, null once it closed
//   hang-up       {connection}
//   socket-open   {socket}              a WebSocket to the hub
//   socket-send   {socket, frames}      sockets.ts writes them; a call
//                 frame's `as` names the credential it carries
//   socket-receive {socket, count}      {frames, closed?}
//   socket-close  {socket}

import type { Outcome } from "@corbits-experimental/core-protocol/conformance";
import { connect, type Connection } from "./connection.ts";
import { headersOf, pathOf, shownHeaders, type HubRequest } from "./request.ts";
import type { HubSession } from "./session.ts";
import { openSocket, type SentFrame, type Ws } from "./sockets.ts";
import { framesOf, type Frames } from "./streams.ts";
import type { Json } from "./testee.ts";

interface Asked extends HubRequest {
  readonly stream?: string;
  readonly connection?: string;
  readonly socket?: string;
  readonly count?: number;
  readonly text?: string;
  readonly frames?: readonly (
    (SentFrame & { readonly as?: string }) | { readonly hex: string } | string
  )[];
}

type Held = (asked: Asked) => Promise<unknown>;

function named<T>(held: ReadonlyMap<string, T>, name = ""): T {
  const found = held.get(name);
  if (found === undefined) throw new Error(`nothing is held as ${name}`);
  return found;
}

export class HeldOpen {
  private readonly streams = new Map<string, Frames>();
  private readonly connections = new Map<string, Connection>();
  private readonly sockets = new Map<string, Ws>();

  constructor(private readonly session: HubSession) {}

  private readonly calls: Readonly<Record<string, Held>> = {
    "stream-open": async (asked) => {
      const { open, config } = this.session;
      const gone = new AbortController();
      const base = open.bases[(asked.via ?? 1) - 1] ?? open.base;
      const response = await open.fetch(`${base}${pathOf(asked.path)}`, {
        method: asked.method,
        headers: headersOf(config, asked),
        signal: gone.signal,
      });
      const { status, body } = response;
      if (body !== null) {
        const leave = (): void => {
          gone.abort();
        };
        this.streams.set(asked.stream ?? "", framesOf(body, leave));
      }
      return { status, headers: shownHeaders(response.headers) };
    },
    "stream-read": ({ stream, count = 1 }) =>
      named(this.streams, stream).read(count),
    "stream-close": ({ stream }) => {
      named(this.streams, stream).close();
      return Promise.resolve(null);
    },
    connect: async ({ connection = "", via = 1 }) => {
      const { open } = this.session;
      const base = open.bases[via - 1] ?? open.base;
      this.connections.set(connection, await connect(base));
      return null;
    },
    send: (asked) => {
      const { method, text = "" } = asked;
      const headers = headersOf(this.session.config, asked);
      const head = [
        `${method} ${pathOf(asked.path)} HTTP/1.1`,
        "host: hub",
        ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
      ];
      const written = `${head.join("\r\n")}\r\n\r\n${text}`;
      named(this.connections, asked.connection).send(written);
      return Promise.resolve(null);
    },
    answer: ({ connection }) => named(this.connections, connection).answer(),
    "hang-up": ({ connection }) => {
      named(this.connections, connection).close();
      return Promise.resolve(null);
    },
    "socket-open": async ({ socket = "" }) => {
      const { websocket } = this.session.open;
      if (websocket === undefined) throw new Error("the hub serves no socket");
      this.sockets.set(socket, await openSocket(websocket));
      return null;
    },
    "socket-send": ({ socket, frames = [] }) => {
      const to = named(this.sockets, socket);
      for (const frame of frames) {
        const as = typeof frame === "object" && "as" in frame && frame.as;
        const token = as ? this.session.tokenOf(as) : undefined;
        to.send(token ? Object.assign({}, frame, { token }) : frame);
      }
      return Promise.resolve(null);
    },
    "socket-receive": ({ socket, count = 1 }) =>
      named(this.sockets, socket).receive(count),
    "socket-close": ({ socket }) => {
      named(this.sockets, socket).close();
      return Promise.resolve(null);
    },
  };

  // The outcome of `op`, or undefined for no call of these.
  async outcome(
    op: string,
    asked: Json | undefined,
  ): Promise<Outcome | undefined> {
    const call = this.calls[op];
    if (call === undefined) return undefined;
    return { answer: (await call(asked as unknown as Asked)) as Json };
  }

  close(): void {
    for (const stream of this.streams.values()) stream.close();
    for (const one of this.connections.values()) one.close();
    for (const socket of this.sockets.values()) socket.close();
    this.streams.clear();
    this.connections.clear();
    this.sockets.clear();
  }
}
