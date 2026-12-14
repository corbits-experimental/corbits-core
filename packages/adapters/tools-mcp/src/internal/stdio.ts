import { streamLines } from "@corbits-experimental/core-adapter-kit";
import { Lost, parseMessage, type RpcMessage, type Transport } from "./rpc.ts";

export interface StdioServer {
  command: string;
  args?: readonly string[];
  // Added to this process's environment.
  env?: Readonly<Record<string, string>>;
}

type Waiters = Map<unknown, PromiseWithResolvers<RpcMessage>>;

// Hands each answer on the server's stdout to the waiter of its id, until
// the stream ends.
async function route(
  stdout: ReadableStream<Uint8Array>,
  waiters: Waiters,
): Promise<void> {
  try {
    for await (const line of streamLines(stdout)) {
      const message = parseMessage(line);
      if (message === undefined || message.method !== undefined) continue;
      waiters.get(message.id)?.resolve(message);
    }
  } catch {
    // A pipe that fails is a pipe that ended.
  }
}

// MCP's stdio transport: a child process reading messages on its stdin and
// answering on its stdout, one JSON message per line, each answer going to
// the waiter of its id. Messages the server starts itself are not answered:
// this client declares no capability that asks for them. When its stdout
// ends, every waiter fails `Lost`; an abort tells the server to stop with
// `notifications/cancelled`.
export function stdioTransport(name: string, server: StdioServer): Transport {
  const child = Bun.spawn([server.command, ...(server.args ?? [])], {
    stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, ...server.env },
  });
  const waiters: Waiters = new Map();
  const lost = (): Lost => new Lost(`mcp server ${name} exited`);
  let open = true;
  void route(child.stdout, waiters).finally(() => {
    open = false;
    for (const waiter of waiters.values()) waiter.reject(lost());
  });
  // A pipe the server closed fails the write; its exit settles the waiters.
  const write = (message: RpcMessage): void => {
    try {
      if (open) void child.stdin.write(`${JSON.stringify(message)}\n`);
    } catch {
      open = false;
    }
  };
  return {
    async send(message, signal) {
      if (!open) throw lost();
      signal.throwIfAborted();
      const { id } = message;
      if (id === undefined) return void write(message);
      const waiter = Promise.withResolvers<RpcMessage>();
      const abort = (): void => {
        waiter.reject(new Error(`${String(message.method)} aborted`));
        const params = { requestId: id };
        write({ jsonrpc: "2.0", method: "notifications/cancelled", params });
      };
      waiters.set(id, waiter);
      signal.addEventListener("abort", abort, { once: true });
      write(message);
      try {
        return await waiter.promise;
      } finally {
        waiters.delete(id);
        signal.removeEventListener("abort", abort);
      }
    },
    async [Symbol.asyncDispose]() {
      open = false;
      child.kill();
      await child.exited;
    },
  };
}
