// A Model Context Protocol server with one tool, over stdio: one JSON-RPC
// message per line in, one per line out. 04-mcp-tools starts it as a
// process.

import { createInterface } from "node:readline";

const tools = [
  {
    name: "lookup_word",
    description: "The meaning of an English word.",
    inputSchema: { type: "object", properties: { word: { type: "string" } } },
  },
];

function reply(id: unknown, result: unknown): void {
  console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") {
    reply(id, {
      protocolVersion: params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: "dictionary", version: "1.0.0" },
    });
  } else if (method === "tools/list") {
    reply(id, { tools });
  } else if (method === "tools/call") {
    const text = `${params.arguments.word}: a short, shiny insect.`;
    reply(id, { content: [{ type: "text", text }] });
  }
}
