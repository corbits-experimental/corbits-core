// A director without the SDK. Every run runs a `Director`, and `agent` and
// `workflow` only build one. A director is a ref, a hash and a pure
// function, `decide(state, cause)`. Each time something happens to the run,
// `decide` gets the run's state and that cause, and returns commands: issue
// a port call, complete, fail, and so on. This one asks the model for a
// tagline. While the reply is longer than four words, it asks the model to
// shorten it. A runtime starts it as it starts an agent.

import { textOf, type Director } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";
import {
  textRef,
  type Command,
  type IsoTime,
} from "@corbits-experimental/core-protocol";

const taglineDirector: Director = {
  ref: "tagline",
  hash: "tagline-v1",
  // The return type is written out, so a misspelled key in a command is a
  // type error.
  decide(state, cause): Command[] {
    if (cause.type === "started") {
      const product = String(state.status.trigger?.payload);
      return [askModel(`Write a tagline for ${product}.`, cause.at)];
    }
    if (
      cause.type !== "outcome" ||
      cause.event.kind !== "outcome.inference.complete"
    ) {
      return [];
    }
    const { result } = cause.event.data;
    if (!result.ok) return [{ type: "fail", error: result.error }];
    const reply = textOf(result.output.turn);
    if (reply.split(" ").length <= 4) {
      return [{ type: "complete", output: textRef(reply) }];
    }
    return [askModel(`Shorten to four words: ${reply}`, cause.event.at)];
  },
};

function askModel(prompt: string, at: IsoTime): Command {
  return {
    type: "issue",
    port: "inference",
    op: "complete",
    input: {
      source: { sourceId: "default" },
      turns: [{ role: "user", content: [{ type: "text", text: prompt }], at }],
      tools: [],
    },
  };
}

await using app = testRuntime({
  replies: [
    "Bread baked fresh every single morning.",
    "Fresh bread, every morning.",
  ],
});
const run = await app.start(taglineDirector, "a bakery");

console.log(await run.output()); // "Fresh bread, every morning."
// This director keeps no conversation, so the log holds only its two calls
// to the model.
const events = await run.log();
console.log(events.map((event) => event.kind).join(", ")); // "run.started, director.resolved, intent.inference.complete, outcome.inference.complete, intent.inference.complete, outcome.inference.complete, run.completed"
