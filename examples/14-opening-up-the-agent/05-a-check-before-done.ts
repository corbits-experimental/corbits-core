// A check before the agent is done. When a reply asks for no tool, `after`
// runs a module op that checks it cites a source, and the reply waits for
// the verdict. Asked again on the op's outcome, `after` lets a reply that
// passed stand, and the run completes with it; one that failed, it shows
// the model a note, and the model is asked again. `maxTurns` bounds the
// turns of one answer, the replies sent back as well as tool rounds.

import { createLocalRuntime } from "@corbits-experimental/core-local";
import { defineModule, lastReply } from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";
import { type } from "arktype";

const citations = defineModule({
  name: "citations",
  ops: {
    check: {
      input: type({ text: "string" }),
      output: type({ cited: "boolean" }),
    },
  },
});

const agent = defineAgent({
  id: "researcher",
  systemPrompt: "Answer what you are asked, citing a source.",
  modules: [citations],
  maxTurns: 4,
  after: ({ state, cause }) => {
    const verdict = citations.ops.check.outcome(cause);
    if (!verdict) {
      const text = lastReply(state) ?? "";
      return { call: citations.ops.check.issue({ text }) };
    }
    if (verdict.ok && verdict.output.cited) return;
    return { show: "Your answer cites no source. Name one." };
  },
});

await using runtime = createLocalRuntime({
  script: ["Tides follow the moon.", "Tides follow the moon (source: NOAA)."],
  ports: {
    citations: citations.adapter({
      check: ({ text }) => ({
        ok: true,
        output: { cited: /source:/u.test(text) },
      }),
    }),
  },
});
const done = await runtime.run(agent, { input: "What drives the tides?" });
console.log(done.status); // "completed"
console.log(done.output); // "Tides follow the moon (source: NOAA)."
console.log(done.state.usage.assistantTurns); // 2
