// A step that fails can try again, and then the workflow can do something
// else instead. `retry` runs the step again after a short wait. When its
// last attempt has failed, `yield*` throws, and `catch` takes the failure
// like any other error. `isFailed` asks for the one failure this workflow
// has an answer to; every other error is thrown again.

import {
  Failed,
  isFailed,
  tool,
  type,
  workflow,
} from "@corbits-experimental/core";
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

const rate = workflow({
  name: "rate",
  version: "1",
  input: Pair,
  uses: [liveRate, cachedRate],
  *run(flow, pair) {
    try {
      const retry = { attempts: 3, backoff: "10ms" } as const;
      return { live: yield* flow.call(liveRate, pair, { retry }) };
    } catch (error) {
      if (!isFailed(error, "down")) throw error;
      return { cached: yield* flow.call(cachedRate, pair) };
    }
  },
});

await using app = testRuntime();
const run = await app.start(rate, { pair: "EUR/USD" });
const { status, output } = await run.settled();

console.log((await run.calls(liveRate)).length); // 3
console.log(status); // "completed"
console.log(output); // {"cached": "1.08"}
const liveStep = (await run.state()).steps["live_rate"];
console.log([liveStep?.phase, liveStep?.attempt]); // ["failed", 3]
console.log(liveStep?.error); // {"code": "down", "message": "rates service is down"}
