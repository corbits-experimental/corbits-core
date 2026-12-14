// A tiny MCP server's answers, shared by the in-process HTTP fake and the
// stdio fake process.

interface Message {
  jsonrpc: "2.0";
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
}

const TOOLS = [
  {
    name: "echo",
    description: "Echoes text.",
    inputSchema: { type: "object", properties: { text: { type: "string" } } },
  },
  {
    name: "picture",
    description: "A picture.",
    inputSchema: { type: "object" },
  },
  {
    name: "broken",
    description: "Always fails.",
    inputSchema: { type: "object" },
  },
  {
    name: "crash",
    description: "Exits mid-call.",
    inputSchema: { type: "object" },
  },
];

function call(name: unknown, args: Record<string, unknown>): unknown {
  switch (name) {
    case "echo":
      return {
        content: [{ type: "text", text: String(args["text"]) }],
        structuredContent: { echoed: args["text"] },
      };
    case "picture":
      return {
        content: [
          { type: "text", text: "a dot" },
          { type: "image", data: "aGk=", mimeType: "image/png" },
          { type: "resource", resource: { uri: "file:///a.txt", text: "A" } },
          {
            type: "resource_link",
            uri: "https://example.test/b.pdf",
            name: "b.pdf",
            mimeType: "application/pdf",
          },
        ],
      };
    case "broken":
      return {
        content: [{ type: "text", text: "disk on fire" }],
        isError: true,
      };
    default:
      return undefined;
  }
}

// The answer to one message, or undefined for a notification. Two tools
// per page, so a client must follow `nextCursor`.
export function answer(message: Message): Message | undefined {
  const { id, method, params = {} } = message;
  if (id === undefined) return undefined;
  const reply = (result: unknown): Message =>
    ({ jsonrpc: "2.0", id, result }) as Message;
  if (method === "initialize") {
    return reply({
      protocolVersion: params["protocolVersion"],
      capabilities: { tools: {} },
      serverInfo: { name: "fake", version: "1" },
    });
  }
  if (method === "tools/list") {
    const start = Number(params["cursor"] ?? 0);
    const tools = TOOLS.slice(start, start + 2);
    const next =
      start + 2 < TOOLS.length ? { nextCursor: String(start + 2) } : {};
    return reply({ tools, ...next });
  }
  const result =
    method === "tools/call"
      ? call(
          params["name"],
          (params["arguments"] ?? {}) as Record<string, unknown>,
        )
      : undefined;
  if (result !== undefined) return reply(result);
  return {
    jsonrpc: "2.0",
    id,
    error: {
      code: -32_602,
      message: `unknown: ${String(params["name"] ?? method)}`,
    },
  } as Message;
}
