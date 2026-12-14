// Tools from a Model Context Protocol (MCP) server. `tools-mcp` is a tools
// port adapter that lists and calls the tools of MCP servers. Here the
// server is the companion file, started as a process that speaks over
// stdio. The agent names no tools, so, as in 01-agents/04-tools-from-the-port,
// it offers the model what the server lists.

import { join } from "node:path";
import { createToolsMcp } from "@corbits-experimental/core-adapter-tools-mcp";
import { callTool, runLocal } from "@corbits-experimental/core-local";
import { toolResults } from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";

await using tools = createToolsMcp({
  servers: {
    dictionary: {
      command: "bun",
      args: [join(import.meta.dir, "04-mcp-tools.server.ts")],
    },
  },
});
const agent = defineAgent({
  id: "lexicographer",
  systemPrompt: "Define words with the dictionary.",
});

const result = await runLocal(agent, {
  input: "What is a beetle?",
  ports: { tools },
  script: [callTool("lookup_word", { word: "beetle" }), "An insect."],
});

console.log(result.state.tools?.map((tool) => tool.name)); // ["lookup_word"]
console.log(toolResults(result.state)[0]?.text); // "beetle: a short, shiny insect."
console.log(result.output); // "An insect."
