// Port `client`: the executor's side of the binding, its remote ports and
// the worker built on them, against a hub the row plays. Its calls:
//
//   serve    {protocol?: "http" | "ws", replies}  the hub: per operation,
//            its replies in order, `{status?, body?, closes?}`; a call past
//            the last is held open
//   connect  {token, proxy?}  the client of that hub; with `proxy`, in an
//            environment that names a proxy
//   call     {operation, with}  one call the client makes
//   work     {directors}  a worker of that hub, holding a director by each
//            ref, that carries no module
//   heard    {count}  every call the hub had, once it had `count`:
//            [{operation, connection, token, body}]
//   hung-up  once a connection the hub closed is closed at both ends
//   told     {count}  what the worker told its operator of runs it could not
//            run, once it told `count`: [message]
//   proxied  how many connections the proxy had

import {
  createRemotePorts,
  type Director,
  type RemotePorts,
} from "@corbits-experimental/core-protocol";
import { createWorker, type Worker } from "@corbits-experimental/core-worker";
import { createServer, type AddressInfo, type Server } from "node:net";
import { callsTestee, Queue, type Asked, type CallWorld } from "./calls.ts";
import { playHttp, type PlayedHub, type Script } from "./played-hub.ts";
import { playSocket } from "./played-socket.ts";

const PROXY = "HTTP_PROXY";

const camel = (name: string): string =>
  name.replaceAll(/-([a-z])/gu, (_, c: string) => c.toUpperCase());

type Method = (request: unknown, signal: AbortSignal) => Promise<unknown>;

class Client {
  private hub: PlayedHub | undefined;
  private ports: RemotePorts | undefined;
  private worker: Worker | undefined;
  private proxy: Server | undefined;
  private saved: string | undefined;
  private token = "";
  proxied = 0;
  private readonly told = new Queue<string>();

  get open(): PlayedHub {
    if (this.hub === undefined) throw new Error("no hub is played");
    return this.hub;
  }

  async serve({ protocol, replies }: Asked): Promise<void> {
    const script = replies as Script;
    this.hub = await (protocol === "ws"
      ? playSocket(script)
      : playHttp(script));
  }

  async connect({ token, proxy }: Asked): Promise<void> {
    if (proxy === true) await this.named();
    this.token = String(token);
    this.ports = createRemotePorts({
      endpoint: this.open.endpoint,
      token: this.token,
    });
  }

  call({ operation, with: request }: Asked, signal: AbortSignal) {
    const [port = "", op = ""] = String(operation).split(".");
    const ports = this.ports as unknown as Record<
      string,
      Record<string, Method>
    >;
    const method = ports[camel(port)]?.[camel(op)];
    if (method === undefined) throw new Error("no such operation");
    return method(request, signal);
  }

  work({ directors }: Asked): Promise<void> {
    this.worker = createWorker({
      endpoint: this.open.endpoint,
      token: "worker-token",
      directors: (directors as string[]).map((ref): Director => ({
        ref,
        hash: "h",
        decide: () => [],
      })),
      backoffMs: 5,
      onError: (error, runId) => {
        if (runId !== undefined) this.told.put((error as Error).message);
      },
    });
    return Promise.resolve();
  }

  tellings({ count }: Asked): Promise<string[]> {
    return Promise.all(
      Array.from({ length: Number(count) }, () => this.told.take("a report")),
    );
  }

  async close(): Promise<void> {
    await this.ports?.[Symbol.asyncDispose]();
    await this.hub?.close();
    await this.worker?.[Symbol.asyncDispose]();
    if (this.proxy === undefined) return;
    this.proxy.close();
    if (this.saved === undefined) delete process.env[PROXY];
    else process.env[PROXY] = this.saved;
  }

  // A proxy that takes no request, named by the environment until the row
  // ends.
  private async named(): Promise<void> {
    const proxy = createServer((socket) => {
      this.proxied += 1;
      socket.destroy();
    });
    this.proxy = proxy;
    await new Promise<void>((resolve) => {
      proxy.listen(0, "127.0.0.1", resolve);
    });
    this.saved = process.env[PROXY];
    const { port } = proxy.address() as AddressInfo;
    process.env[PROXY] = `http://127.0.0.1:${String(port)}`;
  }
}

function world(): CallWorld {
  const client = new Client();
  return {
    calls: {
      serve: (asked) => client.serve(asked),
      connect: (asked) => client.connect(asked),
      call: (asked, signal) => client.call(asked, signal),
      work: (asked) => client.work(asked),
      "hung-up": () => client.open.hungUp(),
      told: (asked) => client.tellings(asked),
      heard: ({ count }) => client.open.heard(Number(count)),
      proxied: () => Promise.resolve(client.proxied),
    },
    close: () => client.close(),
  };
}

export const clientTestee = (): ReturnType<typeof callsTestee> =>
  callsTestee("the client", world);
