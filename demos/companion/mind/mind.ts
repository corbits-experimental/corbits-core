// A mind worker: claims the companion's runs and its tasks in pool `mind`
// and drives them. Two run at once, each under its own credential, so
// either can be killed and the other takes the run over once its lease
// runs out.
//
// Each run's own tools run with the code its director carries; the tools port
// beside them is Pip's voice (voice.ts).
//
//   HUB_URL=<endpoint> HUB_TOKEN=<token> COMPANION_DATA=<dir> \
//     bun demos/companion/mind/mind.ts
import {
  allowAll,
  createAccessStatic,
} from "@corbits-experimental/core-adapter-access-static";
import { createToolsFromHandlers } from "@corbits-experimental/core-adapter-kit";
import { worker } from "@corbits-experimental/core-service";
import { companion } from "./companion.ts";
import { MIND_POOL, TASK_REF, TIMING } from "./config.ts";
import { answers } from "./model.ts";
import { tidy } from "./tidy.ts";
import { speak, transcribe, transcriberKind } from "./voice.ts";

const hub = process.env["HUB_URL"];
const token = process.env["HUB_TOKEN"];
if (hub === undefined || token === undefined) {
  throw new Error("HUB_URL and HUB_TOKEN must be set");
}
const { inference, kind } = answers();

await using working = worker({
  hub,
  token,
  uses: [companion, tidy],
  ...(inference ? { inference } : {}),
  // What the layer calls itself, and the agent is not shown.
  adapters: { tools: createToolsFromHandlers({ tools: [speak, transcribe] }) },
  // Starting the task touches the person's files: the person decides.
  access: createAccessStatic({
    rules: [
      {
        action: `director:${TASK_REF}@${MIND_POOL}`,
        resource: "*",
        decision: "ask",
        reason: "Tidying moves the person's files.",
      },
      allowAll,
    ],
  }),
  // A short lease, so a dead worker's run moves to the other one quickly.
  lease: TIMING.mindLease,
});
console.log(`mind ready (${kind}, ${transcriberKind()})`);
await working.stopped;
