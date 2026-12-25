import { abortable } from "@corbits-experimental/core-protocol";
import { ask, Lost, type RpcMessage, type Transport } from "./rpc.ts";

export type Client = { request: Request } & AsyncDisposable;

export type Request = (
  method: string,
  params: unknown,
  signal: AbortSignal,
) => Promise<unknown>;

type Message = (
  method: string,
  params: unknown,
) => RpcMessage & { method: string };

// A transport `open` made, once the handshake is done; one it fails on is
// closed.
async function handshaken(
  name: string,
  open: () => Transport,
  message: Message,
  signal: AbortSignal,
): Promise<Transport> {
  const transport = open();
  try {
    const clientInfo = { name: "intx", version: "0.0.0" };
    const init = {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo,
    };
    await ask(name, transport, message("initialize", init), signal);
    const method = "notifications/initialized";
    await transport.send({ jsonrpc: "2.0", method }, signal);
    return transport;
  } catch (error) {
    await transport[Symbol.asyncDispose]();
    throw error;
  }
}

type Closed = PromiseLike<void>;

// One connection, shared by every call made while it is the client's: an
// abort ends that call's wait alone, and the connecting only once no call
// waits for it. `gone` is called when it failed to connect or was given up,
// then with what resolves once it is closed.
class Connection {
  readonly ready: Promise<Transport>;
  private readonly stop = new AbortController();
  private connecting = true;
  private waiting = 0;

  constructor(
    connect: (signal: AbortSignal) => Promise<Transport>,
    private readonly gone: (connection: Connection, closed?: Closed) => void,
  ) {
    this.ready = connect(this.stop.signal);
    this.ready.then(
      () => {
        this.connecting = false;
      },
      () => {
        gone(this);
      },
    );
  }

  async transport(signal: AbortSignal): Promise<Transport> {
    this.waiting += 1;
    try {
      return await abortable(signal, () => this.ready);
    } finally {
      this.waiting -= 1;
      if (this.connecting && this.waiting === 0) {
        this.giveUp();
      }
    }
  }

  // Ends the connecting; a transport ready all the same is closed.
  private giveUp(): void {
    this.stop.abort();
    const closed = this.ready.then(
      (transport) => transport[Symbol.asyncDispose](),
      () => {},
    );
    this.gone(this, closed);
  }
}

// A server's JSON-RPC client over the transports `open` makes, connected
// (`initialize`, then `notifications/initialized`) on first use and again
// on the use after its connection was lost (a process that exited, a
// session the server forgot), as MCP asks; the request that found it lost
// fails.
export function client(name: string, open: () => Transport): Client {
  let nextId = 1;
  let current: Connection | undefined;
  const message: Message = (method, params) => ({
    jsonrpc: "2.0",
    id: nextId++,
    method,
    params,
  });
  const connect = (signal: AbortSignal): Promise<Transport> =>
    handshaken(name, open, message, signal);
  // The connections let go that still close: nobody waits for them but the
  // dispose.
  const closing = new Set<Promise<void>>();
  const forget = (connection: Connection, closed?: Closed): void => {
    if (current === connection) current = undefined;
    if (closed === undefined) return;
    const done = Promise.resolve(closed)
      .catch(() => {})
      .finally(() => closing.delete(done));
    closing.add(done);
  };
  return {
    async request(method, params, signal) {
      signal.throwIfAborted();
      const connection = (current ??= new Connection(connect, forget));
      const on = await connection.transport(signal);
      try {
        return await ask(name, on, message(method, params), signal);
      } catch (error) {
        // The first to hear that it was lost closes it; the client may be
        // on a new one by the time the others do.
        if (error instanceof Lost && current === connection) {
          const closed = on[Symbol.asyncDispose]();
          forget(connection, closed);
          await closed;
        }
        throw error;
      }
    },
    async [Symbol.asyncDispose]() {
      const transport = await current?.ready.catch(() => null);
      current = undefined;
      await transport?.[Symbol.asyncDispose]();
      await Promise.all(closing);
    },
  };
}
