// In a plan, `onFailure` names the step that takes a failure over, by its
// id. When the last attempt of the live step has failed, that step runs,
// and the run goes on without the failed one. A step that comes after the
// failed one is skipped (04-a-step-after-several.steps).

import { Failed, tool, type } from "@corbits-experimental/core";
import { plan } from "@corbits-experimental/core/plan";
import { testRuntime } from "@corbits-experimental/core/testing";

const Pair = type({ pair: "string" });
const liveRate = tool({
  name: "live_rate",
  input: Pair,
  run: (): string => {
    throw new Failed({ code: "down", message: "rates service is down" });
  },
});
const cachedRate = tool({
  name: "cached_rate",
  input: Pair,
  run: () => "1.08",
});

const rate = plan({ name: "rate", input: Pair }, (p) => {
  p.call("live", liveRate, p.input, {
    retry: { attempts: 3, backoff: "10ms" },
    onFailure: "cached",
  });
  // A step that `onFailure` names runs only when a failure is handed to it.
  p.call("cached", cachedRate, p.input);
});

await using app = testRuntime();
const run = await app.start(rate, { pair: "EUR/USD" });
const { status, output } = await run.settled();

console.log((await run.calls(liveRate)).length); // 3
console.log(status); // "completed"
console.log(output); // {"cached": "1.08"}
const liveStep = (await run.state()).steps["live"];
console.log([liveStep?.phase, liveStep?.attempt, liveStep?.routedTo]); // ["routed", 3, "cached"]
console.log(liveStep?.error?.message); // "step live: tool live_rate answered with an error: rates service is down"
