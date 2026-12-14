// An agent does not have to name its tools. A runtime reaches the world
// outside it through ports, and one of them, the tools port, lists the
// tools it can call. An agent that leaves out `tools` is offered whatever
// that port lists when the run starts. Here the port lists the `tools`
// given to `runLocal`; elsewhere it could list the tools of an MCP server
// or a shell. The list is kept in the run's state, so a run that resumes
// later offers the same tools.

import {
  callTool,
  defineTool,
  runLocal,
} from "@corbits-experimental/core-local";
import { defineAgent } from "@corbits-experimental/core";
import { type } from "arktype";

const addNote = defineTool({
  name: "add_note",
  description: "Save a note.",
  input: type({ text: "string" }),
  handler: ({ text }) => `saved "${text}"`,
});

const agent = defineAgent({
  id: "note-taker",
  systemPrompt: "Keep the user's notes with your tools.",
});

const result = await runLocal(agent, {
  input: "Note that the demo is on Friday.",
  tools: [addNote],
  script: [callTool("add_note", { text: "Demo on Friday" }), "Done."],
});

console.log(result.state.tools?.map((tool) => tool.name)); // ["add_note"]
console.log(result.output); // "Done."
