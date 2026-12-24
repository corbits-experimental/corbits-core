# @corbits-experimental/core

Agents, tools and workflows that outlive the process they run in. Every run
is kept as a log. After a crash, another process reads the log and goes on
from there.

It needs [Bun](https://bun.sh) 1.4.4 or later, and is experimental: the API may change in any
release before 1.0.

```sh
bun add @corbits-experimental/core
```

The package is TypeScript source. A `tsconfig.json` that `bun init` wrote works as
it is; in one of your own, set `"allowImportingTsExtensions": true` and
`"noEmit": true`.

## An agent with a tool

```ts
import { agent, run, tool, type } from "@corbits-experimental/core";
import { scripted } from "@corbits-experimental/core/testing";

const shipped = tool({
  name: "shipped",
  description: "Says when an order was shipped.",
  input: type({ orderId: "string" }),
  run: ({ orderId }) => (orderId === "42" ? "on Monday" : "not yet"),
});
const helper = agent({
  name: "helper",
  instructions: "You help customers of a kitchen shop.",
  tools: [shipped],
});
const answer = await run(helper, "Where is order 42?", {
  inference: scripted([shipped.calls({ orderId: "42" }), "It left on Monday."]),
});
console.log(answer);
// -> It left on Monday.
```

`scripted` stands in for a model, so this runs without a key. For a real one,
leave `inference` out and give the agent a `model`, such as
`anthropic("claude-sonnet-5-5")`, which reads its key from
`ANTHROPIC_API_KEY`.

[GUIDE.md](GUIDE.md) goes on from here in small steps. If you come from version
0.48, [MOVING.md](MOVING.md) names the new form of everything you used.

## What is where

| Import         | What it is for                                                                              |
| -------------- | ------------------------------------------------------------------------------------------- |
| `core`         | tools, agents, workflows, and `runtime`, which keeps their runs                             |
| `core/testing` | a runtime for tests: scripted replies, and time that passes when you say so                 |
| `core/sqlite`  | keeps runs in one SQLite file                                                               |
| `core/stored`  | loads a workflow that is data, from a database or an editor                                 |
| `core/plan`    | writes such a workflow in code; experimental, it may change or go                           |
| `core/lint`    | a rule for oxlint that finds a forgotten `yield*`                                           |
| `core/node`    | for `@corbits-experimental/core-service` alone; it may change in any release without a word |

A hub with workers in several processes is a package of its own,
`@corbits-experimental/core-service`.
