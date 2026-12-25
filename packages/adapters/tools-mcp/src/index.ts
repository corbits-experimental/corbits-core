import {
  createToolsFromHandlers,
  type Fetch,
  type Tool,
} from "@corbits-experimental/core-adapter-kit";
import type { Tools } from "@corbits-experimental/core-protocol";
import { client, type Client, type Request } from "./internal/client.ts";
import { answerOf, type CallResult } from "./internal/content.ts";
import { httpTransport, type HttpServer } from "./internal/http.ts";
import { stdioTransport, type StdioServer } from "./internal/stdio.ts";

export type { HttpServer, StdioServer };
export type McpServer = HttpServer | StdioServer;

export interface ToolsMcpOptions {
  // By name; with more than one, each tool is offered as `<name>__<tool>`.
  servers: Readonly<Record<string, McpServer>>;
  // For the HTTP servers; defaults to the global fetch.
  fetch?: Fetch;
}

interface Listed {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

// Every page of `tools/list`, one after another as each names the next.
async function listOf(
  request: Request,
  signal: AbortSignal,
  cursor?: string,
): Promise<Listed[]> {
  const params = cursor === undefined ? {} : { cursor };
  const page = (await request("tools/list", params, signal)) as {
    tools?: Listed[];
    nextCursor?: string;
  };
  const tools = page.tools ?? [];
  if (page.nextCursor === undefined) return tools;
  return [...tools, ...(await listOf(request, signal, page.nextCursor))];
}

function clientsOf(options: ToolsMcpOptions): [string, Client][] {
  const send = options.fetch ?? ((url, init) => fetch(url, init));
  return Object.entries(options.servers).map(([name, server]) => [
    name,
    client(name, () =>
      "url" in server
        ? httpTransport(name, server, send)
        : stdioTransport(name, server),
    ),
  ]);
}

// The `tools` port over Model Context Protocol servers, each connected on
// first use. A call goes to the server whose last listing offered its name;
// a name none offered lists them again before it is `not-found`. Disposing
// ends every session and process.
export function createToolsMcp(
  options: ToolsMcpOptions,
): Tools & AsyncDisposable {
  const servers = clientsOf(options);
  const prefix = (name: string) => (servers.length > 1 ? `${name}__` : "");
  const list = async (signal: AbortSignal): Promise<Tool[]> => {
    const listed = servers.map(async ([name, { request }]) =>
      (await listOf(request, signal)).map((tool): Tool => {
        const { description = "", inputSchema = { type: "object" } } = tool;
        return {
          name: prefix(name) + tool.name,
          description,
          inputSchema,
          handler: async (args, use) =>
            answerOf(
              (await request(
                "tools/call",
                { name: tool.name, arguments: args },
                use.signal,
              )) as CallResult,
            ),
        };
      }),
    );
    return (await Promise.all(listed)).flat();
  };
  return {
    ...createToolsFromHandlers({ tools: list }),
    async [Symbol.asyncDispose]() {
      await Promise.all(
        servers.map(([, server]) => server[Symbol.asyncDispose]()),
      );
    },
  };
}
