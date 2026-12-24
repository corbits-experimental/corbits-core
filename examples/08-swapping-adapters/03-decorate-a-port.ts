// A port is an interface, so to decorate one you write another that calls
// it. This one sits in front of any inference adapter and blanks out a word
// before the provider sees it. It changes only what the provider is sent:
// the run's log still holds what the user wrote.

import { createInferenceScripted } from "@corbits-experimental/core-adapter-inference-scripted";
import { agent, runtime } from "@corbits-experimental/core";
import { textOf, type Inference } from "@corbits-experimental/core-protocol";

const provider = createInferenceScripted({ script: ["Stored."] });
const redactingInference: Inference = {
  complete: async (input, context, signal) => {
    const turns = input.turns.map((turn) => ({
      ...turn,
      content: turn.content.map((block) =>
        block.type === "text"
          ? { ...block, text: block.text.replaceAll("hunter2", "[redacted]") }
          : block,
      ),
    }));
    return provider.complete({ ...input, turns }, context, signal);
  },
};

const vault = agent({ name: "vault", instructions: "Store what you're told." });
// The runtime's `inference` answers every agent, in place of its own model.
await using app = runtime({ inference: redactingInference });
const run = await app.start(vault, "My password is hunter2.");

console.log(await run.output()); // "Stored."
const [sentTurn] = provider.requests[0]?.turns ?? [];
console.log(sentTurn && textOf(sentTurn)); // "My password is [redacted]."
const [loggedTurn] = (await run.state()).conversation;
console.log(loggedTurn && textOf(loggedTurn.turn)); // "My password is hunter2."
