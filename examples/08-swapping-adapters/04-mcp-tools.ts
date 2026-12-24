// Tools from a Model Context Protocol (MCP) server. `tools-mcp` is a tools
// port adapter that lists and calls the tools of MCP servers. Here the
// server is the companion file, started as a process that speaks over
// stdio. The agent says `tools: "port"`, so, as in
// 01-agents/04-tools-from-the-port, it offers the model what the server
// lists.

import { join } from "node:path";
import { createToolsMcp } from "@corbits-experimental/core-adapter-tools-mcp";
import { agent, toolResults } from "@corbits-experimental/core";
import { calls, testRuntime } from "@corbits-experimental/core/testing";

await using tools = createToolsMcp({
  servers: {
    dictionary: {
      command: "bun",
      args: [join(import.meta.dir, "04-mcp-tools.server.ts")],
    },
  },
});
const lexicographer = agent({
  name: "lexicographer",
  instructions: "Define words with the dictionary.",
  tools: "port",
});

await using app = testRuntime({
  adapters: { tools },
  // No `tool` of this program stands for `lookup_word`, so its call is
  // written by name.
  replies: [calls("lookup_word", { word: "beetle" }), "An insect."],
});
const run = await app.start(lexicographer, "What is a beetle?");
const output = await run.output();
const state = await run.state();

console.log(state.tools?.map((tool) => tool.name)); // ["lookup_word"]
console.log(toolResults(state)[0]?.text); // "beetle: a short, shiny insect."
console.log(output); // "An insect."
