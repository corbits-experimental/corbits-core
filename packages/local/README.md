# @corbits-experimental/core-local

Runs directors in one process. It wires the reference executor to memory
adapters and is a small node with no hub: it starts runs, fires their timers,
starts the children they spawn and tells each parent when a child ends
. Every port can be swapped. It imports the
protocol, the executor, the adapter kit and adapters, and never the SDK:
it runs any `Director`, whoever built it.

The repository [README](../../README.md#interchange) shows `runLocal` on
a hello agent, with a tool, and on sqlite.

## One run: `runLocal`

`runLocal(director, options?)` starts one run on a runtime of its own,
drives it and every child it spawns until it has ended or waits on
something only a caller can send (a gate's answer, a module's input, a
message, a signal), and resolves what `runtime.run` resolves (below) with the run's log as
`events`. The run starts from `input` (the payload of a `manual` trigger;
`null` when absent) or from `trigger`, any other `Trigger`, not both, and
with `principal` and `labels` as `start` takes them (below). To
answer what a run waits on, drive it with a runtime.

## What a run resolves

`runtime.run(runId)` and `runLocal` resolve the protocol's `RunReport`,
read with its `runReport`, so a run reads the same as the
hub's `GET /runs/:id` serves it:

| field        | what it is                                                                                               |
| ------------ | -------------------------------------------------------------------------------------------------------- |
| `runId`      | the run's id                                                                                             |
| `status`     | `running`, `completed`, `failed` or `cancelled`                                                          |
| `output`     | the run's output read from its ref; `undefined` unless it completed                                      |
| `error?`     | the `Failure` it failed with                                                                             |
| `reply?`     | the text of its latest assistant turn (the protocol's `lastReply`)                                       |
| `gates`      | the gates open in its tree, a child's included, as `gates({ runId })` lists them                         |
| `waitingOn?` | for a run that waits: `"answer"`, `"child"`, `"input"`, `"signal"`, `"timer"` or `"message"` (see below) |
| `state`      | the folded `RunState`                                                                                    |

`waitingOn` is as the protocol's run report defines it; `"timer"` is only seen when
the runtime was disposed first, and `"executor"` never, since the runtime
is its runs' only executor.

A run started in a pool (`pool` in its start options), or a child whose
`child.spawned` names one, records it on its `run.started` and runs here
all the same: one runtime runs every pool. A named child resolves through `directors` like any run started
elsewhere.

## A runtime: `createLocalRuntime`

`createLocalRuntime(options?)` returns a `LocalRuntime`, which is
`AsyncDisposable`. Every method takes run ids as plain strings.

- `start(director, { input | trigger, runId?, hash?, principal?, sigs?, labels? })`
  appends `run.started` and resolves the run id; `runId` picks it (a UUID
  otherwise), `principal` records who started it and `labels` what it is for
  , both copied to its children and told to every port
  call of the run; `sigs`, what `principal` signed, stays on `run.started` alone.
- `run(runId)` drives the run, and every child it spawns, until it has
  ended or waits on something only a caller can send (the protocol's
  `isSettled`, as the hub's client stops: a gate with a deadline returns
  at once, its timer left armed), or has nothing queued, no timer to fire
  and every child it waits on settled. A timer that fires once `run` has
  returned drives the run on, as a hub's worker would. It resolves a
  `RunReport`, and rejects with an error from work nobody awaited (a
  timer's wakeup, a child's drive), which also stops the runtime.
  `run(director, options?)`, with what `start` takes, starts a run and
  drives it the same way; its report carries the new `runId`. `start` is
  for a run another call drives, or one not driven yet.
- `answer(gate, answer)` answers an open gate with a `GateAnswer`; `gate`
  is a row of `gates` (or of a report's `gates`), and `undefined` is
  refused with `no open gate to answer`, as is a second answer to a gate
  while the first is still queued. `send(runId, text)` sends a
  message to the run's conversation; `cancel(runId, { reason, principal?, sigs? })`
  cancels it, `principal` recording who did (the status view's `cancelRequested`);
  `push(runId, input)` adds any `NewInput`, such as a signal.
- `fork(runId, { through })` starts a new run whose log is the
  run's first `through` events (the protocol's `forkRun`) and resolves its id; `run` drives it on from the cut. A cut the
  protocol refuses is refused with its message, which names the nearest
  cuts either side.
- `state(runId)` and `events(runId, { stored? })` read the run's folded
  state and its log, each value its blobs hold put back; with `stored`,
  the events as the log holds them, which is what a chain covers
  ; `watch(runId)` yields its events as they are appended, from the
  first, and ends after its terminal event or once the runtime is
  disposed: the protocol's `followEvents`, as the hub's `/stream` is.
- `gates({ runId?, labels? })` lists the gates open in one run's tree, or
  with no `runId` on every live run of its stores, of the runs carrying
  every one of `labels`, as the protocol's `OpenGate`,
  a `GateView` with its `runId`, `parentRunId?` and `directorRef`, the rows of the hub's
  `GET /gates`: a workflow's gates are its children's, which its own
  `gates` view does not hold.
- `erase(runId)` deletes an ended run's blobs and keeps its log, so a
  signed log still verifies and its content reads absent; `delete(runId)`
  removes an ended run, its blobs and then its log, and its id starts no
  run again (`run-deleted`). Each refuses a run that has not ended
  (`run-live`), and `erase` a runtime with no blob store. `erase(runId, values)` deletes only the blobs of the values named
  (`{ seq, path }`), of a run that need not have ended: a value its state
  still holds is refused `value-in-use`, one kept in its event
  `invalid-request`. `erase(runId, { unnamed: true })` deletes every blob
  of the run its log and queued inputs do not name, as the hub's erase
  route does, and records nothing. `delete` of an id with no log removes
  what was put or queued under it and is refused `no-such-run`.
- Disposing it (`await using`) cuts the executor off mid-cycle, as a crash
  would; the log stays as it is, and `start` is refused after.

`cancel` may be called while `run` drives the run: `run` then resolves the
cancelled run, and every call in flight sees its `signal` abort. A `run`
pending when the runtime is disposed resolves the run as its log holds it
at the cut, usually `running` with no `waitingOn`.

Inputs are taken with the protocol's `pushInput` (`acceptInput`,
`answerInput`, `cancelInput`) and runs started with `startRequested`, as
the hub takes them, so each is refused with the hub's words. A refused
input never reaches the run. Each of these rejects with a `LocalError`, whose `failure` is the
`Failure` the hub answers the same call with (`failure.code`, such as
`run-ended` or `no-such-run`), its message the
failure's.

A local director needs nothing beyond `@corbits-experimental/core` and `@corbits-experimental/core-local`, which
re-exports the adapter kit's `defineTool` and `Tool` and the scripted
model's `say` and `callTool`. A tool is given once, to the agent or
workflow: the director carries its handler (`Director.tools`), which the
default tools port runs. A person in the loop takes a few lines:

```ts
import {
  callTool,
  createLocalRuntime,
  defineTool,
} from "@corbits-experimental/core-local";
import { defineAgent } from "@corbits-experimental/core";

const deploy = defineTool({
  name: "deploy",
  description: "Deploys, once a person says yes.",
  handler: () => ({ pending: { request: "ok?" } }),
});
const agent = defineAgent({
  id: "deployer",
  systemPrompt: "Deploy when asked.",
  tools: [deploy],
});
await using runtime = createLocalRuntime({
  script: [callTool("deploy"), "Deployed."],
});
const waiting = await runtime.run(agent, { input: "deploy" });
console.log(waiting.waitingOn); // "answer"
const [gate] = waiting.gates; // what the tool asked
await runtime.answer(gate, { content: "yes" });
const done = await runtime.run(waiting.runId);
console.log(done.status, done.output); // "completed Deployed."
```

A conversation stays open between messages:

```ts
import { createLocalRuntime } from "@corbits-experimental/core-local";
import { defineAgent } from "@corbits-experimental/core";

const agent = defineAgent({
  id: "chat",
  systemPrompt: "Chat.",
  conversation: "open",
});
await using runtime = createLocalRuntime({
  script: ["Hi!", "Fine, thanks."],
});
const { runId } = await runtime.run(agent, { input: "hello" });
await runtime.send(runId, "how are you?");
const { reply, waitingOn } = await runtime.run(runId);
console.log(reply, waitingOn); // "Fine, thanks. message"
```

## Tools in a sidecar

An agent with `isolation` runs unchanged: its tools run in an
in-process sidecar, where a tool reads a credential the agent named by that
name, and the executor stops the sidecar when the run ends. The value never
reaches the log.

```ts
import {
  callTool,
  defineTool,
  runLocal,
} from "@corbits-experimental/core-local";
import { defineAgent } from "@corbits-experimental/core";

const invoices = defineTool({
  name: "invoices",
  description: "Open invoices.",
  handler: (_args, { credential }) =>
    credential("apiKey") === "sk-test" ? "INV-7" : "no key",
});
const agent = defineAgent({
  id: "billing",
  systemPrompt: "Answer questions about invoices.",
  tools: [invoices],
  isolation: {
    credentials: { apiKey: "billing-api-key" },
  },
});
const result = await runLocal(agent, {
  input: "Any open invoices?",
  script: [callTool("invoices"), "Yes, INV-7."],
  secrets: { "billing-api-key": "sk-test" },
});
console.log(result.output); // "Yes, INV-7."
console.log(JSON.stringify(result.events).includes("sk-test")); // false
console.log(result.state.isolation[0]?.status); // "stopped"
```

To run the sidecar as a process, pass an isolation adapter in
`ports.isolation` (`isolation-subprocess` with a `runSidecar` command of your
own).

## Options

`runLocal` and `createLocalRuntime` take the same options, all optional,
except that `directors` is the runtime's alone:

| option       | default                                                                                                                 |
| ------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `ports`      | memory log store, blob store, lease and inbox; the driven ports below                                                   |
| `script`     | `[]`: what the default `inference-scripted` adapter replies, in order                                                   |
| `onDelta`    | none: hears each text, thinking and tool-call block of the default adapter's replies                                    |
| `tools`      | `[]`: tools beside those the directors carry, winning by name                                                           |
| `secrets`    | `{}`: each credential's value by handle, for the default `secrets-memory`                                               |
| `directors`  | none: directors a run may name that no started director reaches                                                         |
| `previous`   | none: older versions kept for the runs under them                                                                       |
| `executorId` | `local-<uuid>`: who holds the leases and appends                                                                        |
| `clock`      | the system clock; stamps events and says when a timer is due                                                            |
| `ids`        | `crypto.randomUUID`; mints event, input and run ids                                                                     |
| `setTimer`   | `setTimeout`: runs `fn` after `ms` and returns a cancel; how the node waits                                             |
| `executor`   | `createExecutor`: the `ExecutorFactory` that makes the executor                                                         |
| `integrity`  | none: the `IntegrityScheme` the runtime, a node, seals every event with at its log store's door, `run.started` included |
| `spill`      | `{ over: 16384 }`: with a blob store, payloads whose JSON is over `over` bytes leave the log                            |

Any port in `ports` replaces the default. The memory blob store is given
only beside the memory log store: a given `logStore` gets none unless
`ports.blobs` is given too, since blobs in memory would lose the content
of a log that outlives the process. The driven defaults are a
scripted inference adapter over `script`, local tools, a memory messaging adapter,
an access policy that allows everything when no access port is given
(access-static's `allowAll`, `matched` naming `allow-all`), in-process sidecars that run the
same tools, and memory secrets holding `secrets` (any agent may use
them). The local tools are those the started directors, and every director
they reach, carry with their handlers (a `defineTool` value, given to
`defineAgent` or `defineWorkflow`), and `tools`, which win by name; a
run's call lists and runs only `tools` and the tools its own director
carries, never another director's of the same name, and so does each
in-process sidecar, holding the tools of the director whose run started it. A
director offering a tool that carries no handler, and that `tools` does not
name, is refused at `start`, naming the tool, unless `ports.tools` or
`ports.isolation` is given to run it. A `ports.tools` is joined with the
handlers the run's director carries, not put in their place: a call to a carried
tool runs its handler, any other goes to the port, and `tools.list` lists
both, a carried tool winning by name. `script` or `onDelta` beside
`ports.inference`, `tools` beside `ports.tools`, or `secrets` beside
`ports.secrets`, is refused: each configures a default that the port
replaces. A module's adapter goes in `ports` under the module's name
(`payments: payments.adapter({ ... })`); `ports` is
checked as written (`CheckedPorts`), so a misspelt port, or anything but
that module's adapter under a module's name, does not compile.

`executor` swaps the executor itself for any `ExecutorFactory` that passes the protocol's `executorCases`.

`clock` and `setTimer` together are how a test drives time: the node asks
`setTimer` to wake it when the next timer is due by `clock`, and to retry
a run another executor holds. `virtualTime(start)` returns the pair for a
time that passes at once, `{ clock, setTimer }`: the clock stands at
`start` (an ISO time) and moves to each timer's due time as `setTimer`
fires it, on the next turn of the event loop, so a day of waits takes no
time and the log reads as if it took the day:

```ts
import { runLocal, virtualTime } from "@corbits-experimental/core-local";
import { defineWorkflow, wait } from "@corbits-experimental/core";

const workflow = defineWorkflow({
  id: "nap",
  steps: { nap: wait({ forMs: 86_400_000 }) },
});
const { state } = await runLocal(workflow, {
  input: "zzz",
  ...virtualTime("2026-03-02T09:00:00Z"),
});
console.log(state.status.endedAt); // "2026-03-03T09:00:00.000Z"
```

A director a run names is found among the directors started, the ones
in `directors`, and everything they reach through `Director.directors` (a
workflow lists the directors its steps run). The runtime is the only
executor on its stores, so a ref none of them names fails the run with
`director-not-found` (its executor is given `failUnresolved`). `directors`
matters only to a runtime that picks up runs another started.

A run is under the version of its director it last recorded. After a deploy, the new version takes over a run under an old one at
its next cause, and `director.resolved` records it. To finish such runs on
the version they began under, give that version in `previous`: it serves
only runs under its own hash, several versions of one ref may be given, and
the children it spawns start on the versions it carries. A run under a
version of a held ref that neither holds makes `run` throw `LocalError`
`unresolved`, with nothing written. `start(director, { hash })` starts a run
under a version given in `previous`.

## Swapping the stores

`ports: { logStore, lease, inbox }` takes any adapters of those ports. On a
persistent family, runs outlive the runtime, and another runtime on the
same stores picks them up where they stopped:

```ts
import { Database } from "bun:sqlite";
import { createInboxSqlite } from "@corbits-experimental/core-adapter-inbox-sqlite";
import { createLeaseSqlite } from "@corbits-experimental/core-adapter-lease-sqlite";
import { createLogStoreSqlite } from "@corbits-experimental/core-adapter-log-store-sqlite";
import { createLocalRuntime } from "@corbits-experimental/core-local";
import { defineAgent } from "@corbits-experimental/core";

const agent = defineAgent({ id: "hello", systemPrompt: "Be brief." });
const database = new Database(":memory:");
const ports = {
  logStore: createLogStoreSqlite({ database }),
  lease: createLeaseSqlite({ database }),
  inbox: createInboxSqlite({ database }),
};
let runId = "";
{
  await using first = createLocalRuntime({ ports });
  runId = await first.start(agent, { input: "hi" });
} // disposed before the run took a step

await using second = createLocalRuntime({
  ports,
  directors: [agent],
  script: ["Hi!"],
});
const { status } = await second.run(runId);
console.log(status); // "completed"
```

It reads no environment variables.
