// A mind worker: claims the companion's runs and its tasks in pool `mind`
// and drives them. Two run at once, each under its own credential, so
// either can be killed and the other takes the run over once its lease
// runs out.
//
// Its tools port serves the directors' tools and Pip's voice (voice.ts).
//
//   HUB_URL=<endpoint> HUB_TOKEN=<token> COMPANION_DATA=<dir> \
//     bun demos/companion/mind/mind.ts
import {
  allowAll,
  createAccessStatic,
} from "@corbits-experimental/core-adapter-access-static";
import { directorTools } from "@corbits-experimental/core-adapter-kit";
import { createExecutor } from "@corbits-experimental/core-executor";
import { createWorker } from "@corbits-experimental/core-worker";
import { companion } from "./companion.ts";
import { MIND_POOL, TASK_REF, TIMING } from "./config.ts";
import { createModel } from "./model.ts";
import { tidy } from "./tidy.ts";
import { speak, transcribe, transcriberKind } from "./voice.ts";

const endpoint = process.env["HUB_URL"];
const token = process.env["HUB_TOKEN"];
if (endpoint === undefined || token === undefined) {
  throw new Error("HUB_URL and HUB_TOKEN must be set");
}
const model = createModel();
const directors = [companion, tidy];

const worker = createWorker({
  endpoint,
  token,
  directors,
  ports: {
    inference: model.inference,
    tools: directorTools(directors, [speak, transcribe]).port,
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
  },
  // A short lease, so a dead worker's run moves to the other one quickly.
  executor: (options) =>
    createExecutor({ ...options, leaseTtlMs: TIMING.mindLeaseTtlMs }),
});
console.log(`mind ready (${model.kind}, ${transcriberKind()})`);

async function stop(): Promise<void> {
  await worker[Symbol.asyncDispose]();
  process.exit(0);
}
process.on("SIGTERM", () => void stop());
process.on("SIGINT", () => void stop());
await worker.stopped;
