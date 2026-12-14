import {
  Fault,
  sseData,
  statusFailure,
  type Fetch,
} from "@corbits-experimental/core-adapter-kit";
import {
  fault,
  Lost,
  parseMessage,
  type RpcMessage,
  type Transport,
} from "./rpc.ts";

export interface HttpServer {
  url: string;
  // Sent with every request, e.g. an authorization header; never quoted in
  // a Failure.
  headers?: Readonly<Record<string, string>>;
}

// The answer to request `id`, from a JSON body or from the event stream the
// server may answer with instead, skipping the server's own messages on it.
async function answerOf(
  response: Response,
  id: RpcMessage["id"],
  signal: AbortSignal,
): Promise<RpcMessage | undefined> {
  const stream = response.headers.get("content-type")?.includes("event-stream");
  const body = response.body ?? new ReadableStream();
  const payloads = stream ? sseData(body, signal) : [await response.text()];
  for await (const data of payloads) {
    const message = parseMessage(data);
    if (message !== undefined && message.id === id && !("method" in message)) {
      return message;
    }
  }
  return undefined;
}

interface State {
  session?: string | undefined;
  version?: string | undefined;
}

function headersOf(server: HttpServer, state: State): Record<string, string> {
  const { session, version } = state;
  return {
    ...server.headers,
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    ...(session === undefined ? {} : { "mcp-session-id": session }),
    ...(version === undefined ? {} : { "mcp-protocol-version": version }),
  };
}

// MCP's Streamable HTTP transport: every message is a POST, and each after
// initialize carries the session id the server handed out and the protocol
// version it agreed. A 404 on a session is the server forgetting it, which
// MCP answers with a new session.
export function httpTransport(
  name: string,
  server: HttpServer,
  fetch: Fetch,
): Transport {
  const state: State = {};
  return {
    async send(message, signal) {
      const headers = headersOf(server, state);
      const init = {
        method: "POST",
        headers,
        body: JSON.stringify(message),
        signal,
      };
      const response = await fetch(server.url, init).catch((error: unknown) => {
        throw signal.aborted
          ? error
          : fault(`mcp server ${name} unreachable`, true);
      });
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 404 && state.session !== undefined) {
          throw new Lost(`mcp server ${name} ended the session`);
        }
        const refused = `mcp server ${name} answered ${String(response.status)}`;
        throw new Fault(statusFailure(refused, response).error);
      }
      state.session = response.headers.get("mcp-session-id") ?? state.session;
      if (message.id === undefined) return void (await response.body?.cancel());
      const answer = await answerOf(response, message.id, signal);
      if (message.method === "initialize") {
        const result = answer?.result as
          { protocolVersion?: string } | undefined;
        state.version = result?.protocolVersion;
      }
      return answer;
    },
    // Ending the session is a courtesy the server may refuse.
    async [Symbol.asyncDispose]() {
      if (state.session === undefined) return;
      const headers = headersOf(server, state);
      await fetch(server.url, { method: "DELETE", headers })
        .then((response) => response.body?.cancel())
        .catch(() => null);
    },
  };
}
