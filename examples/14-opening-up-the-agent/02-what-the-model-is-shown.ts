// What the model reads of what arrives. By default a message reaches the
// model with who it is from, its subject and its attachments. For anything
// else, such as a module's input, the agent's `show` says how it reaches
// the model. And an op tool's `result` says how its output reads, in place
// of JSON.

import { callTool, createLocalRuntime } from "@corbits-experimental/core-local";
import {
  defineModule,
  textOf,
  toolResults,
} from "@corbits-experimental/core-protocol";
import { asTool, defineAgent } from "@corbits-experimental/core";
import { type } from "arktype";

const tickets = defineModule({
  name: "tickets",
  ops: {
    open: {
      input: type({ title: "string" }),
      output: type({ ticketId: "string" }),
    },
  },
  inputs: { closed: type({ ticketId: "string" }) },
});

const helpdesk = defineAgent({
  id: "helpdesk",
  systemPrompt: "File a ticket for each problem you are told of.",
  conversation: "open",
  tools: [
    asTool(tickets.ops.open, {
      description: "Open a ticket.",
      result: ({ ticketId }) => `Ticket ${ticketId} is open.`,
    }),
  ],
  show: ({ cause }) => {
    const closed = tickets.inputs.closed.read(cause);
    return (
      closed &&
      `${closed.principal ?? "Someone"} closed ${closed.data.ticketId}.`
    );
  },
});

await using runtime = createLocalRuntime({
  ports: {
    tickets: tickets.adapter({
      open: () => ({ ok: true, output: { ticketId: "T-7" } }),
    }),
  },
  script: [
    "Hello.",
    callTool("open", { title: "Printer jams" }),
    "Filed as T-7.",
    "Glad it works.",
  ],
});
const { runId } = await runtime.run(helpdesk, { input: "Hi." });

const message = {
  from: "ada@example.com",
  subject: "Printer",
  content: "It jams.",
};
await runtime.push(runId, {
  kind: "input.message",
  data: { inputId: "mail-1", message },
});
await runtime.run(runId);
await runtime.push(
  runId,
  tickets.inputs.closed({ ticketId: "T-7" }, { id: "T-7", principal: "sam" }),
);
const { state } = await runtime.run(runId);

// Tool results are user turns too, so they are left out here.
const userTurns = state.conversation.filter(
  ({ turn }) => turn.role === "user" && turn.content[0]?.type === "text",
);
console.log(userTurns.map(({ turn }) => textOf(turn))); // ["Hi.", "From: ada@example.com\nSubject: Printer\n\nIt jams.", "sam closed T-7."]
console.log(toolResults(state).map((toolResult) => toolResult.text)); // ["Ticket T-7 is open."]
