// `agent` describes an agent: a name and its instructions. `run` runs it
// once, from start to finish, in this process, and gives its answer. One
// such execution is a run. A run that fails has no answer, so `run` throws
// then. The model here is scripted: `scripted` lists its replies in order.
// So the example runs offline and prints the same thing every time.
// 08-a-real-provider uses a real model instead.

import { agent, run } from "@corbits-experimental/core";
import { scripted } from "@corbits-experimental/core/testing";

const greeter = agent({
  name: "greeter",
  instructions: "Greet the user in one short sentence.",
});

const answer = await run(greeter, "Hi, I'm Ada.", {
  inference: scripted(["Hello, Ada!"]),
});

console.log(answer); // "Hello, Ada!"
