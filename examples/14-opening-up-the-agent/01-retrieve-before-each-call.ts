// Context the model did not ask for. An agent's `before` is called before
// each new model request. Here it returns a `call` that searches a
// knowledge base with the user's last message, and the request waits until
// the search answers. Then `before` is called again with that answer as
// the cause, and its `show` gives the passages to the model. The search and
// the passages are in the log like any other event.

import { createInferenceScripted } from "@corbits-experimental/core-adapter-inference-scripted";
import { createLocalRuntime } from "@corbits-experimental/core-local";
import { defineModule, textOf } from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";
import { type } from "arktype";

const knowledgeBase = defineModule({
  name: "kb",
  ops: {
    search: {
      input: type({ query: "string" }),
      output: type({ passages: "string[]" }),
    },
  },
});

const librarian = defineAgent({
  id: "librarian",
  systemPrompt: "Answer from the passages you are shown.",
  conversation: "open",
  modules: [knowledgeBase],
  before: ({ state, cause }) => {
    const searchOutcome = knowledgeBase.ops.search.outcome(cause);
    if (searchOutcome?.ok) {
      return { show: searchOutcome.output.passages.join("\n") };
    }
    if (searchOutcome) return { show: "No passages." };
    const lastUserTurn = state.conversation.findLast(
      ({ turn }) => turn.role === "user",
    );
    const query = lastUserTurn ? textOf(lastUserTurn.turn) : "";
    return { call: knowledgeBase.ops.search.issue({ query }) };
  },
});

const inference = createInferenceScripted({
  script: ["Ten days.", "On the first."],
});
await using runtime = createLocalRuntime({
  ports: {
    inference,
    kb: knowledgeBase.adapter({
      search: ({ query }) => ({
        ok: true,
        output: {
          passages: query.includes("refund")
            ? ["Refunds take ten days."]
            : ["Invoices go out on the first."],
        },
      }),
    }),
  },
});

const { runId, reply } = await runtime.run(librarian, {
  input: "How long is a refund?",
});
console.log(reply); // "Ten days."
await runtime.send(runId, "When are invoices sent?");
console.log((await runtime.run(runId)).reply); // "On the first."

// The model read each question with what the search found.
const requestTurns = inference.requests.map((request) =>
  request.turns.map((turn) => textOf(turn)),
);
console.log(requestTurns.map((turns) => turns.at(-1))); // ["How long is a refund?\nRefunds take ten days.", "When are invoices sent?\nInvoices go out on the first."]
const events = await runtime.events(runId);
const searches = events.filter((event) => event.kind.startsWith("intent.kb"));
console.log(searches.length); // 2
