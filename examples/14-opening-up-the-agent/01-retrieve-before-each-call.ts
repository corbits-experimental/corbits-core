// Context the model did not ask for. An agent's `before` is called before
// each new model request. Here it returns a `call` that searches a
// knowledge base with the user's last message, and the request waits until
// the search answers. Then `before` is called again with that answer as
// the cause, and its `show` gives the passages to the model. The search and
// the passages are in the log like any other event.

import { agent, defineModule, textOf, type } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const knowledgeBase = defineModule({
  name: "kb",
  ops: {
    search: {
      input: type({ query: "string" }),
      output: type({ passages: "string[]" }),
    },
  },
});

const librarian = agent({
  name: "librarian",
  instructions: "Answer from the passages you are shown.",
  conversation: true,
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

await using app = testRuntime({
  replies: ["Ten days.", "On the first."],
  adapters: {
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

const chat = app.chat(librarian);
console.log(await chat.send("How long is a refund?")); // "Ten days."
console.log(await chat.send("When are invoices sent?")); // "On the first."

// The model read each question with what the search found.
const lastTurns = app.asked.map(({ turns }) => turns.at(-1));
console.log(lastTurns.map((turn) => turn && textOf(turn))); // ["How long is a refund?\nRefunds take ten days.", "When are invoices sent?\nInvoices go out on the first."]
const events = await chat.run.log();
const searches = events.filter((event) => event.kind.startsWith("intent.kb"));
console.log(searches.length); // 2
