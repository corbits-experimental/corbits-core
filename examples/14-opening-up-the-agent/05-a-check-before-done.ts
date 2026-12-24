// A check before the agent is done. When a reply asks for no tool, `after`
// runs a module op that checks it cites a source, and the reply waits for
// the verdict. Asked again on the op's outcome, `after` lets a reply that
// passed stand, and the run completes with it; one that failed, it shows
// the model a note, and the model is asked again. `turnsPerReply` bounds
// the turns of one answer, the replies sent back as well as tool rounds.

import {
  agent,
  defineModule,
  lastReply,
  type,
} from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";

const citations = defineModule({
  name: "citations",
  ops: {
    check: {
      input: type({ text: "string" }),
      output: type({ cited: "boolean" }),
    },
  },
});

const researcher = agent({
  name: "researcher",
  instructions: "Answer what you are asked, citing a source.",
  modules: [citations],
  limits: { turnsPerReply: 4 },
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

await using app = testRuntime({
  replies: ["Tides follow the moon.", "Tides follow the moon (source: NOAA)."],
  adapters: {
    citations: citations.adapter({
      check: ({ text }) => ({
        ok: true,
        output: { cited: /source:/u.test(text) },
      }),
    }),
  },
});
const run = await app.start(researcher, "What drives the tides?");
const { status, output } = await run.settled();
console.log(status); // "completed"
console.log(output); // "Tides follow the moon (source: NOAA)."
console.log((await run.state()).usage.assistantTurns); // 2
