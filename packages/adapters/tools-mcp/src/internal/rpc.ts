import { Fault } from "@corbits-experimental/core-adapter-kit";
import { failure } from "@corbits-experimental/core-protocol";

// A JSON-RPC 2.0 message as MCP frames it: a request has `method` and `id`,
// a notification `method` alone, an answer `id` and `result` or `error`.
export interface RpcMessage {
  jsonrpc: "2.0";
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string };
}

// One connection to a server: sends a message and resolves to the answer to
// it, or to undefined for a notification. A throw of `Lost` says the
// connection is gone.
export interface Transport extends AsyncDisposable {
  send(
    message: RpcMessage,
    signal: AbortSignal,
  ): Promise<RpcMessage | undefined>;
}

export type Client = { request: Request } & AsyncDisposable;

export type Request = (
  method: string,
  params: unknown,
  signal: AbortSignal,
) => Promise<unknown>;

export class Lost extends Error {}

export const fault = (message: string, retryable = false): Fault =>
  new Fault(failure({ message, code: "provider-error", retryable }));

export function parseMessage(text: string): RpcMessage | undefined {
  try {
    return (JSON.parse(text) as RpcMessage | null) ?? undefined;
  } catch {
    return undefined;
  }
}

// Sends request `message` and reads its answer's result; a JSON-RPC error
// is the server's own failure.
async function ask(
  name: string,
  on: Transport,
  message: RpcMessage & { method: string },
  signal: AbortSignal,
): Promise<unknown> {
  const answer = await on.send(message, signal);
  const { method } = message;
  if (answer === undefined)
    throw fault(`mcp server ${name}: no answer to ${method}`);
  if (answer.error === undefined) return answer.result;
  throw fault(`mcp server ${name}: ${answer.error.message}`);
}

// A server's JSON-RPC client over the transports `open` makes, connected
// (`initialize`, then `notifications/initialized`) on first use and again
// on the use after its connection was lost (a process that exited, a
// session the server forgot), as MCP asks; the request that found it lost
// fails.
export function client(name: string, open: () => Transport): Client {
  let nextId = 1;
  let ready: Promise<Transport> | undefined;
  const message = (method: string, params: unknown) =>
    ({ jsonrpc: "2.0", id: nextId++, method, params }) as const;
  const connect = async (signal: AbortSignal): Promise<Transport> => {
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
  };
  return {
    async request(method, params, signal) {
      ready ??= connect(signal).catch((error: unknown) => {
        ready = undefined;
        throw error;
      });
      const used = ready;
      const on = await used;
      try {
        return await ask(name, on, message(method, params), signal);
      } catch (error) {
        // The first to hear that it was lost closes it; the client may be
        // on a new one by the time the others do.
        if (error instanceof Lost && ready === used) {
          ready = undefined;
          await on[Symbol.asyncDispose]();
        }
        throw error;
      }
    },
    async [Symbol.asyncDispose]() {
      const transport = await ready?.catch(() => null);
      ready = undefined;
      await transport?.[Symbol.asyncDispose]();
    },
  };
}
