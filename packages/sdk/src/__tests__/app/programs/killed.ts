// One program over one file, run more than once: `first` works on a call until it is killed, `second` goes on.
import { runtime, tool, workflow } from "../../../index.ts";
import { sqlite } from "../../../sqlite.ts";

const [, , file = "", turn] = process.argv;
const slow = tool({
  name: "slow",
  idempotent: true,
  run: async () => {
    if (turn === "second") return "done";
    console.log("in the call");
    await Bun.sleep(120_000);
    return "never";
  },
});
const job = workflow({
  name: "job",
  version: "1",
  uses: [slow],
  *run(flow) {
    return yield* flow.call(slow, {});
  },
});
await using app = runtime({
  stores: sqlite(file),
  uses: [job],
  reclaim: true,
  onWarning: (m) => console.log(m),
});
if (turn === "first") await (await app.start(job)).output();
const [run] = await app.live();
console.log(await run?.output());
