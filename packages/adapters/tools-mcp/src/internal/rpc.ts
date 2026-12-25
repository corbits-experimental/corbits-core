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
export async function ask(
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
