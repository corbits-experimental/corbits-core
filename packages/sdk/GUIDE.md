# Tools, agents and workflows

We build one small shop. It begins as one tool and ends as a service on several machines. Each part adds to the part before.

The code on this page is one program. It is type-checked and run as it stands, and `// ->` shows what a line prints. The model's replies are written by hand, so you need no key to follow.

1. [A tool](#1-a-tool)
2. [An agent](#2-an-agent)
3. [A conversation](#3-a-conversation)
4. [A person says yes](#4-a-person-says-yes)
5. [When something fails](#5-when-something-fails)
6. [A workflow](#6-a-workflow)
7. [Undo](#7-undo)
8. [Waiting](#8-waiting)
9. [Several things at once](#9-several-things-at-once)
10. [Names](#10-names)
11. [A new version](#11-a-new-version)
12. [After a crash](#12-after-a-crash)
13. [In a server](#13-in-a-server)
14. [Several processes](#14-several-processes)
15. [More about agents](#15-more-about-agents)
16. [A workflow that is data](#16-a-workflow-that-is-data)

## 1. A tool

A tool is a function with a name and the shape of its input.

```ts
import { tool, type } from "@corbits-experimental/core";

const shipped = tool({
  name: "shipped",
  description: "Says when an order was shipped.",
  input: type({ orderId: "string" }),
  run: ({ orderId }) => (orderId === "42" ? "on Monday" : "not yet"),
});
```

A model reads the `description` to choose the tool. An input that does not fit the shape never reaches `run`. `run` may be async, and it gives any JSON.

## 2. An agent

An agent is a model with instructions and tools. It calls the tools it needs, then answers.

```ts
import { agent, run } from "@corbits-experimental/core";
import { scripted } from "@corbits-experimental/core/testing";

const helper = agent({
  name: "helper",
  // model: anthropic("claude-opus-4-1"),
  instructions: "You help customers of a kitchen shop.",
  tools: [shipped],
});
```

`run` runs it once and gives its answer.

```ts try
const answer = await run(helper, "Where is order 42?", {
  inference: scripted([shipped.calls({ orderId: "42" }), "It left on Monday."]),
});
console.log(answer);
// -> It left on Monday.
```

`scripted` stands in for the model. First it calls the tool, then it answers. In your program, leave `inference` out and give the agent a `model`: `anthropic(..)`, `openai(..)`, or `fallback(..)` around several. The key is read from the environment.

## 3. A conversation

`run` keeps nothing. A **runtime** keeps runs and lets you talk to them. An agent with `conversation: true` stays open for the next message. With `output`, its reply is data of that shape. A reply that does not fit is asked for again; after three in a row the run fails with the code `invalid-output`.

```ts
const greeter = agent({
  name: "greeter",
  instructions: "You help customers of a kitchen shop.",
  tools: [shipped],
  output: type({ message: "string", topic: "'order' | 'other'" }),
  conversation: true,
});
```

In a test, use `testRuntime`. Its `replies` are the model's.

```ts
import { testRuntime } from "@corbits-experimental/core/testing";
```

```ts try
await using app = testRuntime({
  replies: [
    { message: "Hello!", topic: "other" },
    { message: "It left on Monday.", topic: "order" },
  ],
});
const chat = app.chat(greeter);
console.log((await chat.send("Hi")).message);
// -> Hello!
for await (const text of chat.send("Where is 42?").text("message")) {
  console.log(text);
  // -> It left on Monday.
}
```

A reply can be awaited, or read as it comes. `.text("message")` gives the text of one field. Looping over the reply itself gives every part: text, thinking, and the tools it calls.

Each conversation has an id. `app.chat(greeter, { runId })` begins it with the first message, or goes on with it if it is there. So a server needs only that one line. The first message is text or blocks. If it needs attachments or a payload, start the run first with `app.start`, then send.

## 4. A person says yes

Some tools should not run because a model says so. `approve` gives the reason to ask a person, or `false` to let the call through.

```ts
const refund = tool({
  name: "refund",
  description: "Refund an order.",
  input: type({ orderId: "string", euros: "number > 0" }),
  approve: ({ euros }) => euros > 50 && "Refunds over 50 EUR need a person.",
  run: ({ euros }) => ({ refunded: euros }),
});
const support = agent({
  name: "support",
  instructions: "You help customers of a kitchen shop.",
  tools: [shipped, refund],
  conversation: true,
});
```

The run now waits at a **gate**: a question to a person.

```ts try
await using app = testRuntime({
  replies: [refund.calls({ orderId: "42", euros: 80 }), "Sorry, I may not."],
});
const chat = app.chat(support, {
  onGate: async (gate) => {
    console.log(gate.reason);
    // -> Refunds over 50 EUR need a person.
    await gate.deny("past 30 days");
  },
});
console.log(await chat.send("I want my 80 euros back."));
// -> Sorry, I may not.
const [call] = await chat.calls(refund);
console.log(call?.error?.code);
// -> denied
```

`onGate` is told once of each gate. It may answer, or post the question somewhere and return; then the reply waits for whoever answers. If it throws, it is told again with the next message.

A tool's `run` has a second argument too. In `use.context` it says whose run the call is in: `runId`, `labels`, `principal`, and `parentRunId` in a child. A child has the labels of the run that started it. So take what decides who somebody is from the labels, and never from the model: `run: ({ at }, use) => book(at, use.context.labels?.["patient"])`.

`approve` holds wherever the call comes from. A tool that has it runs only if the log says that somebody was asked about this call and it was let through. Its second argument is the run's context, so a rule can look at `labels` too.

`calls` gives what a tool was asked and what it gave. Use the tool's name where you have no `tool` for it: `chat.calls("refund")`.

A tool can also put its own question to a person, and give the answer as its result: `run: () => pending<string>("Which colour?")`. The gate is then answered with `gate.answer("red")`. An answer is any JSON, and what a tool gives and what a person answers are kept in the same way.

## 5. When something fails

A tool throws to fail. `Failed` carries a code, so that others can tell failures apart. An agent sees the failure and goes on.

```ts
import { Failed, isFailed } from "@corbits-experimental/core";

const stock = new Map([["mug", 2]]);
const held = new Map<string, string>();
const reserve = tool({
  name: "reserve",
  input: type({ order: "string", sku: "string" }),
  run: ({ order, sku }) => {
    const left = stock.get(sku) ?? 0;
    if (left === 0) {
      throw new Failed({ code: "sold-out", message: `no ${sku} left` });
    }
    stock.set(sku, left - 1);
    held.set(order, sku);
    return { sku };
  },
});
```

If trying again may help, say so: `new Failed({ code, message, retryable: true, retryAfterMs: 2000 })`.

Everything this package throws about a run is a `Failed` too. `isFailed(error, "sold-out")` tells whether an error is one with that code. These you will meet:

| Code                                 | What happened                                                                            |
| ------------------------------------ | ---------------------------------------------------------------------------------------- |
| `tool-error`                         | a tool threw something that is no `Failed`                                               |
| `threw`                              | a workflow's function did                                                                |
| `invalid-input`, `invalid-arguments` | what a workflow or a tool was given does not fit its shape                               |
| `invalid-output`                     | what a tool, a workflow or a model gave does not                                         |
| `denied`                             | a person said no                                                                         |
| `timeout`                            | nothing came in time                                                                     |
| `interrupted`                        | a crash cut the call off, and nobody knows what it did                                   |
| `stopped`, `cancelled`               | somebody ended the run                                                                   |
| `not-undone`                         | the run failed and an undo did too; `error.cause` is why the run failed                  |
| `never-waited-for`, `not-in-uses`    | a mistake in a workflow: a forgotten `yield*`, a missing `uses`                          |
| `max-turns`                          | an agent was not done: raise `limits.turnsPerReply` if it needs more turns for one reply |
| `waits`                              | in a test, the run waits for what nobody will bring                                      |

A server meets some more; they are in [part 13](#13-in-a-server).

An error becomes JSON as `{ code, message, .. }`, so a server can send it.

## 6. A workflow

An agent decides what to do next. In a workflow you decide, in a function. `yield*` means: do this, and wait for what it gives.

```ts
import { workflow } from "@corbits-experimental/core";

const charge = tool({
  name: "charge",
  input: type({ order: "string", cents: "number" }),
  run: ({ order, cents }) => ({ chargeId: `ch_${order}_${cents}` }),
});
const first = workflow({
  name: "order",
  version: "1",
  input: type({ id: "string", sku: "string", cents: "number" }),
  uses: [reserve, charge],
  *run(flow, { id, sku, cents }) {
    yield* flow.call(reserve, { order: id, sku });
    const { chargeId } = yield* flow.call(charge, { order: id, cents });
    return { chargeId };
  },
});
```

`uses` lists every tool, agent and workflow it calls.

```ts try
console.log(await run(first, { id: "A", sku: "mug", cents: 400 }));
// -> { chargeId: "ch_A_400" }
```

Each step's result is written to a log. If the process dies, the function runs again from its top, and a step that is in the log gives its result at once. So the function must do the same each time:

- Read the clock with `flow.now()`.
- Do everything else that varies in a tool: random numbers, files, requests.

A step does nothing until it is waited for with `yield*`. A step you forgot is told as an error. A helper of your own is not a step, so nobody can tell:

```ts
import type { Flow } from "@corbits-experimental/core";

function* pay(flow: Flow<typeof charge>, order: string, cents: number) {
  const { chargeId } = yield* flow.call(charge, { order, cents });
  return chargeId;
}
```

`pay(flow, "A", 400)` without `yield*` does nothing at all. There is a lint rule for it. Add it to oxlint's config:

```json
{
  "jsPlugins": ["@corbits-experimental/core/lint"],
  "rules": { "core/yield-star": "error" }
}
```

It finds helpers of the same file, not imported ones.

## 7. Undo

If the charge fails, the mug should go back. `undo` says how. When the workflow fails later, the undos run, newest first.

```ts
const release = tool({
  name: "release",
  input: type({ order: "string" }),
  idempotent: true,
  run: ({ order }) => {
    const sku = held.get(order);
    if (sku === undefined) return;
    held.delete(order);
    stock.set(sku, (stock.get(sku) ?? 0) + 1);
  },
});
const giveBack = tool({
  name: "give_back",
  input: type({ order: "string", "paid?": { chargeId: "string" } }),
  idempotent: true,
  run: ({ order, paid }) => `gave back ${paid?.chargeId ?? order}`,
});
const book = tool({
  name: "book",
  input: type({ id: "string", sku: "string" }),
  run: ({ id, sku }) => {
    if (sku === "piano") {
      throw new Failed({ code: "too-big", message: "no van is big enough" });
    }
    return { tracking: `t-${id}` };
  },
});
const second = workflow({
  name: "order",
  version: "2",
  input: type({ id: "string", sku: "string", cents: "number" }),
  uses: [reserve, release, charge, giveBack, book],
  *run(flow, { id, sku, cents }) {
    yield* flow.call(
      reserve,
      { order: id, sku },
      { undo: () => flow.call(release, { order: id }) },
    );
    const { chargeId } = yield* flow.call(
      charge,
      { order: id, cents },
      { undo: (paid) => flow.call(giveBack, { order: id, paid }) },
    );
    const { tracking } = yield* flow.call(book, { id, sku });
    return { chargeId, tracking };
  },
});
```

```ts try
stock.set("piano", 1);
await using app = testRuntime();
const sold = await app.start(second, { id: "B", sku: "piano", cents: 900 });
try {
  await sold.output();
} catch (error) {
  console.log(isFailed(error, "too-big"), stock.get("piano"));
  // -> true 1
}
console.log((await sold.calls(giveBack))[0]?.output);
// -> gave back ch_B_900
```

`start` gives a handle to the run. `output()` gives what the workflow returns, or throws why it failed.

A crash can cut a charge off, and then nobody knows what it gave. Its undo runs without `paid`. That is why `paid` is optional in `give_back`.

**An undo may run twice.** If a crash cuts off an undo, it is done again, because one that is left out would be worse. So write an undo that does no harm the second time, and say so with `idempotent: true`. `release` above looks up what the order holds and finds nothing the second time. If the word is missing, `onWarning` is told.

You can catch a failure in the workflow with `try` and `catch`. Ask with `isFailed` and throw the rest again. A bare `catch {}` also hides your own mistakes, such as reading a field that is not there.

A step also takes `timeout: "5s"` and `retry: { attempts: 3, backoff: "1s" }`. Mark a tool `idempotent: true` if doing it twice does no harm. A call that a crash cut off is then made again. Otherwise it fails as `interrupted`. For a payment, send the provider a key that stays the same, such as the order's id, and mark the tool `idempotent`.

## 8. Waiting

A workflow can wait for a person, for time, or for something from outside. What comes from outside is an input of a **module**:

```ts
import { defineModule } from "@corbits-experimental/core";

const courier = defineModule({
  name: "courier",
  inputs: { delivered: type({ id: "string" }) },
});
const Order = type({ id: "string", sku: "string", cents: "number" });
const third = workflow({
  name: "order",
  version: "3",
  input: Order,
  uses: [reserve, release, charge, giveBack, book, courier],
  *run(flow, { id, sku, cents }) {
    if (cents > 10_000) {
      yield* flow.approve("manager", { id, cents }, { timeout: "24h" });
    }
    yield* flow.call(
      reserve,
      { order: id, sku },
      { undo: () => flow.call(release, { order: id }) },
    );
    const { chargeId } = yield* flow.call(
      charge,
      { order: id, cents },
      { undo: (paid) => flow.call(giveBack, { order: id, paid }) },
    );
    yield* flow.call(book, { id, sku });
    yield* flow.receive(courier.inputs.delivered, {
      where: (parcel) => parcel.id === id,
      timeout: "7d",
    });
    return { chargeId };
  },
});
```

| Step                      | What it waits for                                                       |
| ------------------------- | ----------------------------------------------------------------------- |
| `flow.approve(name, ..)`  | a person's yes; a no fails with the code `denied`                       |
| `flow.ask(name, ..)`      | a person's answer; with `output`, one of that shape, or it asks again   |
| `flow.message()`          | the next message to the run                                             |
| `flow.receive(input, ..)` | a module's input; one that `where` does not take stays for whoever does |
| `flow.sleep("24h")`       | time, or a `Date`                                                       |
| `flow.child(agent, ..)`   | another workflow, or an agent without `conversation`, which never ends  |

A `timeout` that passes fails with the code `timeout`. In a test, time passes when you say so.

```ts try
await using app = testRuntime();
const one = await app.start(third, { id: "C", sku: "mug", cents: 20_000 });
const gate = await one.gate("manager");
await gate.approve();
const { waitingOn } = await one.settled();
console.log(waitingOn);
// -> input
await one.push(courier.inputs.delivered({ id: "C" }, { id: "web-1" }));
console.log(await one.output());
// -> { chargeId: "ch_C_20000" }

const late = await app.start(third, { id: "D", sku: "mug", cents: 20_000 });
await late.gate("manager");
await app.pass("24h");
console.log((await late.settled()).error?.code);
// -> timeout
```

What a run handle does:

- `gate(name)` waits for that gate. `gates()` gives those open now, without waiting.
- `approve`, `deny` and `answer` come back once the answer is written down.
- `push(input)` comes back once the run has taken the input, with the event it became. If the id was given before, it gives the first event, and nothing happens twice. `push(input, { wait: false })` comes back once the input is written down. What can be known to be wrong throws at once: `invalid-input` where the data does not fit, as the input is made, and `unknown-module` where the workflow does not use the module. What the run refuses later is told to `onWarning`.
- `settled()` says how the run stands once only somebody outside can move it: `status`, `waitingOn`, `gates`, `reply`, `output`, `error`.
- `output()` waits as long as somebody may still answer. After some seconds it tells `onWarning` what it waits for. In a test nobody else can answer, so it throws `waits` at once, and so does `gate` where no gate has that name.
- `log()`, `state()` and `calls()` give what is there so far and wait for nothing. `events()` goes on as things happen.

An input goes to the run it is pushed to. A child is a run of its own: to give a child what it waits for, find its id in `(await run.state()).children` and push to `app.open(id)`. A gate needs none of this; `run.gate` finds those of the children too.

A message to a workflow that never asks for one with `flow.message()` stays in the log, and nobody is told.

There are three ways to end a run. `stop(why)` ends a workflow and undoes what it did; the run then stands as `failed`, with the code `stopped`. `cancel(why)` ends any run and undoes nothing; it stands as `cancelled`. `stop` comes back once the run has taken it; `stop(why, { wait: false })` only leaves it there, where no worker may be at hand. Closing the runtime ends no run: it rests, and goes on when somebody takes it up.

None of the three runs a `finally` in the workflow. It runs when the function itself returns or fails, and may run again after a crash, as all of the function does. So what has to be put right in the world belongs in an `undo`.

## 9. Several things at once

`flow.all` waits for all, `flow.race` for the first. Both take steps, and helpers of your own.

```ts
const nightly = workflow({
  name: "nightly",
  version: "1",
  input: type("string[]"),
  uses: [reserve],
  *run(flow, skus) {
    const held = yield* flow.all(
      skus.map((sku, i) => flow.call(reserve, { order: `night-${i}`, sku })),
      { concurrency: 2, tolerate: 1 },
    );
    const done = yield* flow.race({
      told: flow.ask("count"),
      late: flow.sleep("1h"),
    });
    return { held: held.filter((one) => one !== null).length, ...done };
  },
});
```

```ts try
stock.set("cup", 1);
await using app = testRuntime();
const night = await app.start(nightly, ["cup", "cup"]);
await night.gate("count");
await app.pass("1h");
console.log(await night.output());
// -> { held: 1, winner: "late", output: null }
```

`tolerate: 1` lets one fail, and it gives `null`. The one that loses a race is let go. A `finally` in it runs, but takes no more steps. There is no step that puts one deadline over several others. Put them in a helper and race it against `flow.sleep`.

To gather messages until nobody has written for five seconds, race the next one against a sleep, again and again:

```ts
const gather = workflow({
  name: "gather",
  version: "1",
  *run(flow) {
    const said: string[] = [];
    for (;;) {
      const next = yield* flow.race({
        more: flow.message(),
        quiet: flow.sleep("5s"),
      });
      if (next.winner === "quiet") return said;
      said.push(next.output);
    }
  },
});
```

```ts try
await using app = testRuntime();
const run = await app.start(gather);
await run.send("a mug");
await app.pass("4s");
await run.send("no, two");
await app.pass("5s");
console.log(await run.output());
// -> [ "a mug", "no, two" ]
```

A chat can answer several quick messages at once too. Gather them before you send:

```ts
function gathering(quietMs: number) {
  let said: string[] = [];
  return async (text: string): Promise<string | undefined> => {
    const mine = said;
    const count = mine.push(text);
    await Bun.sleep(quietMs);
    if (mine.length > count) return undefined; // more has come
    said = [];
    return mine.join("\n");
  };
}
```

```ts try
await using app = testRuntime({ replies: ["Two mugs, on Monday."] });
const chat = app.chat(support);
const typed = gathering(20);
async function hear(text: string): Promise<void> {
  const all = await typed(text);
  if (all !== undefined) console.log(await chat.send(all));
  // -> Two mugs, on Monday.
}
await Promise.all([hear("a mug"), hear("no, two"), hear("when?")]);
```

The chat stays a chat, with `onGate` and streaming. But what is gathered is only in memory: a crash in these moments loses it, and all messages of one chat must come to one process. If that will not do, keep what comes in your own database until it is sent. A conversation that itself waits until it is quiet does not exist yet.

## 10. Names

The log knows every step by a name, and `run.gate` finds a gate by it. You need the names when you read a log.

| What                                  | Its name                                       |
| ------------------------------------- | ---------------------------------------------- |
| a call, a child                       | the tool's, the agent's or the workflow's name |
| `approve`, `ask`                      | the name you give                              |
| `sleep`, `message`, `receive`         | `sleep`, `message`, the input's name           |
| the second of one name, and the third | `reserve-2`, `reserve-3`                       |
| an undo                               | `undo-reserve`                                 |
| the deadline of `receive`             | `delivered-timeout`                            |

The numbers follow the order in which the function comes to the steps. If the order may change, give a step a name of its own: `flow.call(reserve, { order, sku }, { name: "gift" })`.
A gate's `name` is what `run.gate(..)` takes: the step's name, or for a model's call the tool's: `run.gate("refund")`. A step asked a second time is `manager-2`, and `run.gate("manager")` finds it too. Two calls of one tool make two gates of one name. Each gate has an `id` of its own to tell them apart.

## 11. A new version

A run under way must find the function it began with. So when you change what the function does, change its `version`, and keep the old one in `previous`.

```ts
const order = workflow({
  name: "order",
  version: "4",
  input: Order,
  previous: [third],
  uses: [reserve, release, charge, giveBack, book, courier],
  *run(flow, { id, sku, cents }) {
    if (cents > 50_000) yield* flow.approve("manager", { id, cents });
    yield* flow.call(
      reserve,
      { order: id, sku },
      { undo: () => flow.call(release, { order: id }) },
    );
    const { chargeId } = yield* flow.call(
      charge,
      { order: id, cents },
      { undo: (paid) => flow.call(giveBack, { order: id, paid }) },
    );
    const { tracking } = yield* flow.call(book, { id, sku });
    return { chargeId, tracking };
  },
});
```

**If you forget `previous`**, a run under way goes on in the new function, and `onWarning` is told once. If the new function begins with the same steps, that works. If it does not, the run stops at a gate named `durable-changed-1` and does nothing wrong.

**If you forget the new `version`**, nobody can tell as the program starts, because the log knows a function by its name and version alone. The run stops at the same gate when it comes to the step that differs, and `onWarning` is told then.

That gate is a question to you and not to your staff. Its `type` is `"changed"`, where others are `"approval"` or `"answer"`, so a page for staff can leave it out. Its `reason` says what to do: put the version the run began in into `previous`, start again, and then approve; the run goes on. Approved without that, the same is asked again, as `durable-changed-2`. Denying it ends the run and undoes what it did.

`previous` may have a `previous` of its own. Agents and plans take it too. An agent's version is worked out from what it says, so you only keep the old one.

A tool, its `approve` and a model belong to the definition they are written in. Two definitions of one name and version may live in one process, for instance an agent made for each customer with that customer's key. A run always uses its own. After a restart nobody knows which one was meant, so the runtime refuses to guess: open the run with its definition, `app.open(order, id)`.

## 12. After a crash

To outlive the process, runs need a store. `sqlite(file)` keeps them in one file. If your app has a database open already, give it that: `sqlite(database)`.

```ts
import { runtime, type Runs } from "@corbits-experimental/core";
import { sqlite } from "@corbits-experimental/core/sqlite";

const file = `${process.env["TMPDIR"] ?? "/tmp"}/shop-${crypto.randomUUID()}.db`;
const begin = () => runtime({ stores: sqlite(file), uses: [order, support] });

async function goOn(app: Runs): Promise<void> {
  for (const run of await app.live()) {
    run.settled().catch((error: unknown) => console.error(run.id, error));
  }
}
```

A runtime does not go through its store by itself. `live()` gives the runs that have not ended, and `settled()` makes this runtime go on with one. So call `goOn` once when your program starts. Do not wait for it: a run that sleeps for a day settles after a day.

`uses` lists what those runs may be of. A run whose definition is not there cannot go on. To try a restart in a test, give two runtimes the same `stores: memory()`.

```ts try
let id = "";
{
  await using before = begin();
  const big = { id: "E", sku: "mug", cents: 60_000 };
  stock.set("mug", 5);
  const run = await before.start(order, big);
  await run.gate("manager");
  id = run.id;
}
await using app = begin();
await goOn(app);
const run = app.open(order, id);
await (await run.gate("manager")).approve();
console.log(await run.output());
// -> { chargeId: "ch_E_60000", tracking: "t-E" }
```

A process that works on a run holds a lease on it, so that no other works on it too. A process that is killed leaves its leases behind. They run out after 30 seconds, or `runtime({ lease: "10s" })`, and until then the next process waits, also on the same machine. A program that closes its runtime gives them back at once.

A program that runs alone, one process after the other, need not wait: `runtime({ stores: sqlite(file), reclaim: true })` takes back at once what the killed process left. It cannot take from one that lives. Every process that opens the file with `sqlite(..)` holds a lock on `<file>-open`, which the system lets go when the process ends. While another holds one, nothing is taken, and `onWarning` is told. This needs all who open the file to do it with `sqlite(..)`, on one machine and not over a network drive. If you give an `executorId`, keep it the same: only leases under that name are taken back.

## 13. In a server

Make one runtime when the server starts, and call `goOn`. Each request then needs only the run's id.

```ts
async function handle(app: Runs, request: Request): Promise<Response> {
  const [what, id = ""] = new URL(request.url).pathname.slice(1).split("/");
  const run = app.open(order, id);
  if (what === "orders") {
    const input = Order.assert(await request.json());
    await app.start(order, input, { runId: input.id });
    return new Response("started", { status: 202 });
  }
  if (what === "approve") {
    const gate = (await run.gates()).find((one) => one.name === "manager");
    if (!gate) return new Response("nothing to approve", { status: 409 });
    await gate.approve();
    return new Response("approved");
  }
  const { status } = (await run.state()).status;
  const gates = (await run.gates()).map((one) => one.name);
  return Response.json({ status, gates });
}
```

```ts try
await using app = begin();
await goOn(app);
const ask = async (path: string, body?: object): Promise<string> => {
  const request = body ? { method: "POST", body: JSON.stringify(body) } : {};
  const url = `http://shop.test/${path}`;
  const response = await handle(app, new Request(url, request));
  return response.text();
};
console.log(await ask("orders", { id: "F", sku: "mug", cents: 70_000 }));
// -> started
await app.open(order, "F").gate("manager");
console.log(await ask("status/F"));
// -> {"status":"running","gates":["manager"]}
console.log(await ask("approve/F"));
// -> approved
await app.open(order, "F").output();
console.log(await ask("status/F"));
// -> {"status":"completed","gates":[]}
```

- Do not hold a request open with `output()`. It may wait for a day. `settled()` waits too: for as long as the run is at work, or where no worker is there to go on with it. `state()` and `gates()` say how things are now.
- A webhook may come twice. Give `push` the sender's id as `id`; the second time gives the first event again.
- Two people may answer one gate at the same moment. One is told that it is done, the other gets `not-found`.
- A gate may be a child's: `gate.runId` is the run that asks, and may not be the one you started. `app.open(gate.runId).gates()` finds it again by its `id`.
- Say who approved with `gate.approve({ principal: "pat" })`. It is kept in the log.
- `app.gates({ labels })` gives the open gates of many runs. Set `labels` when you start them.
- Close the runtime when the server stops, so that its leases are free at once.
- A form that is sent twice starts one run if you give `start` a `runId`: the second start throws `run-exists`.

These codes are a caller's fault or the time's, and no fault of your server:

| Code                              | What happened                                                    | Answer |
| --------------------------------- | ---------------------------------------------------------------- | ------ |
| `invalid-input`, `unknown-module` | what came does not fit, or is of no module the workflow uses     | 400    |
| `unauthorized`                    | a hub does not know the token                                    | 401    |
| `no-such-run`                     | no run has this id                                               | 404    |
| `another-definition`              | it is a run of another workflow or agent than you opened it with | 404    |
| `not-found`                       | no such gate is open: somebody has answered it                   | 409    |
| `run-exists`, `run-ended`         | the id is taken; the run is over                                 | 409    |
| `unreachable`                     | the hub cannot be reached; `retryable` is true                   | 503    |

`app.runs({ labels })` lists runs as `live` does, ended ones too, the one that moved last at the end. `run.delete()` removes an ended run and all it held. What it started are runs of their own, and stay. `run.bytes(source)` streams a picture or a file that the log only names.

What only an operator does is on `app.operator`: erase or fork a run.

To erase what a person said, make the runtime with `erasable: true`. End the run first, then `app.operator.erase(id)`. The log stays without its values, and so do the labels, so put no names in labels. Reading the run then throws `erased`.

## 14. Several processes

One process may not be enough. A **hub** keeps the runs and hands out work. **Workers** do the work. Your server connects to the hub, and has the calls a runtime has: `handle` stays as it is. This is a package of its own, so an app without a hub does not install it.

```ts
import { connect, hub, worker } from "@corbits-experimental/core-service";
```

```ts try
await using here = hub({
  stores: sqlite(":memory:"),
  operators: { server: { token: "server-secret" } },
  workers: { a: { token: "a-secret", serves: [order] } },
});
await using working = worker({
  hub: here.url,
  token: "a-secret",
  uses: [order],
});
const app = connect({ hub: here.url, token: "server-secret" });
const run = await app.start(order, { id: "G", sku: "mug", cents: 500 });
console.log((await run.output()).tracking);
// -> t-G
const url = "http://shop.test/status/";
console.log(await (await handle(app, new Request(url + run.id))).text());
// -> {"status":"completed","gates":[]}
```

- Each of the three is usually a program of its own. The tokens come from your secrets.
- Nobody calls `live()` here. When a worker dies, another takes its runs once the lease has run out: 30 seconds, or `worker({ lease: "10s" })`.
- An answer is safe at the hub even when no worker is there. The run goes on when one comes. `push` waits for the worker; in a webhook, use `push(input, { wait: false })`.
- Bring a new version to the workers first, and then to the server. A worker that has only version 1 takes up as version 1 what a server with version 2 starts. `onWarning` of the server is told.
- `startWithin` fails a run that no worker takes in time. The hub looks when a worker asks it for work, so with none connected at all the run waits on.
- If nobody seems to work on a run, `onWarning` is told after some seconds. Start a worker that serves it.
- A gate that somebody else has answered stays in `gates()` until a worker takes the answer. A second answer is then refused.
- A hub writes down whose token asked. So `principal` is refused, and each person or program that approves needs a token. A token may answer every gate, whoever the question is meant for: check that in your server. `scope: { shop: "1" }` beside a token holds it to the runs with those labels.
- `run.delete()` needs an operator with `erase: true`, as `erase` does.
- A hub that cannot be reached throws `unreachable`. A worker tries on, and tells `onWarning` once a minute.
- A hub and a worker close by themselves on SIGTERM and SIGINT, and the process ends once nothing else is left to do. If your program listens for signals itself, or goes on with other work, give them `signals: false` and dispose of them.
- A hub on another machine is reached over `https:`. `ca` and `pin` say which certificate to trust. On a network of your own, `insecure: true` allows `http:`. `worker` and `connect` both take these.
- A hub listens on this machine only. `hostname: "0.0.0.0"` lets others in, and `here.fetch` puts it behind a server you have.

## 15. More about agents

**Agents as tools.** An agent may have other agents and workflows in its `tools`. Give those a `description`.

**A test with more than one model.** `replies` may be a function. It is given what the agent sent: `replies: ({ options }) => ..`, where `options.systemPrompt` tells which agent asks.

**A sandbox.** With `isolation`, an agent's tools run in a process of their own. That process cannot see that a person was asked, so such an agent takes no tool with `approve`. Put the rule into `runtime({ access })`.

**Pictures.** What a tool gives is data, whatever it looks like. For the model to see a picture, say `content`:

```ts
import { content } from "@corbits-experimental/core";

const photo = tool({
  name: "photo",
  description: "Shows a product.",
  input: type({ sku: "string" }),
  run: ({ sku }) =>
    content([
      { type: "text", text: `This is the ${sku}.` },
      {
        type: "image",
        source: {
          kind: "url",
          mediaType: "image/png",
          url: `https://shop.test/${sku}.png`,
        },
      },
    ]),
});
```

**A model for each run.** `model` may be a function. It is asked before each request, and sees the run's labels.

```ts
import { anthropic, extend } from "@corbits-experimental/core";

const keys: Record<string, string> = { ann: "key-1", bob: "key-2" };
const own = agent({
  name: "own",
  instructions: "You help one shop owner.",
  tools: [photo],
  model: ({ state }) => {
    const apiKey = keys[state.status.labels?.["owner"] ?? ""];
    return anthropic("claude-opus-4-1", apiKey ? { apiKey } : {});
  },
});
```

If your app answers all models through an inference port of its own, the agent only names one: `model: { sourceId: "ours", model: "large" }`, with `runtime({ inference })`.

**A layer around an agent.** `extend` hears of everything first, and gives an agent again. What it may add is a list of commands; `inner()` gives those of the agent itself. This one adds nothing yet:

```ts
const watched = extend(support, {
  id: "watched",
  decide: ({ inner }) => inner(),
});
```

**A schema of your own.** `input` may be a JSON Schema, `{ type: "object", properties: { .. } }`. The model is shown it as it stands, and nothing is checked: `run` gets whatever the model gave, and says in its own words what is wrong with it.

**Limits.** `limits: { turnsPerReply: 5, tokensPerRun: 100_000 }`.

**Reading a run.** `textOf`, `lastReply`, `toolResults`, `totalUsage` and `ofKind` read what `run.state()` and `run.log()` give.

## 16. A workflow that is data

If your users build workflows in an editor, a workflow is a document. `load` makes it one you can start.

```ts
import { load } from "@corbits-experimental/core/stored";

const saved = load(
  {
    id: "thanks",
    steps: { charge: { tool: "charge", input: { from: "input" } } },
  },
  { uses: [charge] },
);
```

`plan` writes such a document in code. It is **experimental**: it may change, or go. Use it if you must have the document. Otherwise a function is shorter.

```ts
import { or, plan } from "@corbits-experimental/core/plan";

const thanks = plan(
  { name: "thanks", input: type({ order: "string", cents: "number" }) },
  (p) => {
    const large = p.compute("large", p.input.cents, (cents) => cents > 100);
    const paid = p.call("charge", charge, p.input, { when: large });
    return { paid: or(paid, "nothing to pay") };
  },
);
```

Nothing runs while a plan is written. A step gives a reference, which other steps take as their input. A step with `when` may be skipped, so it is read with `or`.

```ts try
console.log(await run(thanks, { order: "H", cents: 50 }));
// -> { paid: "nothing to pay" }
await using app = testRuntime();
const loaded = await app.start(saved, { order: "I", cents: 5 });
console.log(await loaded.output());
// -> { charge: { chargeId: "ch_I_5" } }
```

`plan(..).document()` gives what to store. A step that computes with a function cannot be stored that way: name the function in the document, and give it to `load` in `functions`. A tool that only your `tools` port serves is named in `uses` as `{ tool: "list" }`.
