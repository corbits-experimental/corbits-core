// An agent does not have to name its tools. A runtime reaches the world
// outside it through ports, and one of them, the tools port, lists the
// tools it can call. An agent with `tools: "port"` is offered whatever that
// port lists when the run starts. Here the port lists the `tools` given to
// the runtime; elsewhere it could list the tools of an MCP server or a
// shell. The list is kept in the run's state, so a run that resumes later
// offers the same tools.

import { agent, tool, type } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const addNote = tool({
  name: "add_note",
  description: "Save a note.",
  input: type({ text: "string" }),
  run: ({ text }) => `saved "${text}"`,
});

const noteTaker = agent({
  name: "note-taker",
  instructions: "Keep the user's notes with your tools.",
  tools: "port",
});

await using app = testRuntime({
  tools: [addNote],
  replies: [addNote.calls({ text: "Demo on Friday" }), "Done."],
});
const run = await app.start(noteTaker, "Note that the demo is on Friday.");
const answer = await run.output();

const { tools } = await run.state();
console.log(tools?.map((offered) => offered.name)); // ["add_note"]
console.log(answer); // "Done."
