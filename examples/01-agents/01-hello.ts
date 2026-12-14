// `defineAgent` describes an agent: an id and a system prompt. `runLocal`
// runs it once, from start to finish, in this process. One such execution
// is a run, and `runLocal` returns what the run ended with. The model here
// is scripted: `script` lists its replies in order. So the example runs
// offline and prints the same thing every time. 08-a-real-provider uses a
// real model instead.

import { runLocal } from "@corbits-experimental/core-local";
import { defineAgent } from "@corbits-experimental/core";

const agent = defineAgent({
  id: "greeter",
  systemPrompt: "Greet the user in one short sentence.",
});

const result = await runLocal(agent, {
  input: "Hi, I'm Ada.",
  script: ["Hello, Ada!"],
});

console.log(result.status); // "completed"
console.log(result.output); // "Hello, Ada!"
