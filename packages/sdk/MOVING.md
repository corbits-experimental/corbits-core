# From 0.48 to 0.49, name by name

Version 0.49 has one way to write an agent, a tool and a workflow. The packages `core-local` and `core-worker` are gone: `core` runs what you write in it, and `core-service` has the hub and the workers. This page gives the new form of every name of 0.48.

`core` is short for `@corbits-experimental/core` here, and so are the others. _None_ means the new form has nothing of its own for it, and says what to do instead.

What is stored stays readable: logs, SQLite files and stored workflows need no change. What becomes of a run under way is said beside each kind: [agents](#an-agent), [workflows in code](#a-workflow-in-code), [workflows of steps](#a-workflow-of-steps).

## Imports

| Old                                                                                                                                                                                  | New                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `core`, `core-local`, and `defineTool` of `core-adapter-kit`                                                                                                                         | `core`                                                                                                                             |
| `say`, `callTool`, scripts, `runLocal` in a test                                                                                                                                     | `core/testing`                                                                                                                     |
| the four SQLite stores                                                                                                                                                               | `core/sqlite`                                                                                                                      |
| `core-worker`                                                                                                                                                                        | `core-service`, a package of its own, which also has a hub and a client that need less said                                        |
| the rest of `core-adapter-kit`, and all of `core-hub` (`createServerTransportWebSocket`), `core-client`, `core-executor` (`createExecutor`) and `core-protocol` (`Command`, `Cause`) | the same, from where they were: for an adapter, a hub or an executor of your own                                                   |
| `defineWorkflow` and the step functions                                                                                                                                              | a `workflow` function, or `core/plan` (experimental)                                                                               |
| `loadWorkflow`                                                                                                                                                                       | `load`, from `core/stored`                                                                                                         |
| `extend`, `wasm`, `asTool`, `ofKind`, `textOf` and the other readers                                                                                                                 | the same, from `core`. `extend` around an agent gives an agent, with its model; give it `previous` where the layer changes         |
| `defineDirector`                                                                                                                                                                     | the same, from `core`. A director that makes a call itself has to issue `access.decide` first, or a tool with `approve` refuses it |
| `LocalRuntime`                                                                                                                                                                       | `Operator`, what `runtime(..).operator` is                                                                                         |
| `WorkflowRegistry`                                                                                                                                                                   | `Named`, from `core/stored`                                                                                                        |
| `Selector`                                                                                                                                                                           | `Ref`, from `core/plan`                                                                                                            |
| `defineModule`                                                                                                                                                                       | the same, from `core`                                                                                                              |

The types of an agent's functions, of a layer, a director and a wasm library (`Before`, `After`, `SeamContext`, `LayerContext`, `WasmLibrary` and so on) are in `core` under the names they had. _None_ stands for the types of steps (`WorkflowStep`, `CallStep`, `ReceiveStep`, `LoopContext`, `PureFunction`), of children (`Child`, `NamedChild`, `NamedSpawn`, `Placed`) and of the old runtime's options (`RunLocalOptions`, `RunLocalResult`, `LocalPorts`, `PortOptions`): the functions that take them now say what they take.

## A tool

| Old                                                      | New                                                                         |
| -------------------------------------------------------- | --------------------------------------------------------------------------- |
| `defineTool({ name, description, input, handler })`      | `tool({ name, description, input, run })`                                   |
| `inputSchema`, with arguments nobody checks              | the JSON Schema as `input`                                                  |
| gives `{ content: x }`                                   | gives `x`. Blocks, for the model to see a picture, are `content([..])`      |
| gives `{ content, isError: true }` or `{ error }`        | `throw new Failed({ code, message, retryable, retryAfterMs })`              |
| gives `{ pending: { request } }`                         | gives `pending<Answer>(request)`                                            |
| an access rule `{ action: "tool:x", decision: "ask" }`   | `approve` on the tool. Rules still work, and the stricter of the two stands |
| a handler that hands on what another tool's handler gave | None: put the shared code in a function, and call it from both              |

What a tool gives is data, whatever it looks like. An answer of an old shape is taken as data too, and `onWarning` is told once for each tool, with the new way. Look for these warnings while you move.

A list, a number, a boolean or `null` that a tool gives is in the log as `{ value: x }`, and an object whose one key is `value` is wrapped again. `flow.call` and `run.calls` take it out. A stored workflow reads it by its path, so write `.value` there.

## An agent

| Old: `defineAgent({ .. })`                                                                                                         | New: `agent({ .. })`                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `id`                                                                                                                               | `name`                                                                                                         |
| `systemPrompt`                                                                                                                     | `instructions`                                                                                                 |
| `source: { sourceId, model }` with an inference adapter in `ports`                                                                 | `model: anthropic(..)`, `openai(..)` or `fallback(..)`                                                         |
| the same `source`, with an inference port of your own                                                                              | `model: { sourceId, model }`, with `runtime({ inference })`                                                    |
| `source` as a function                                                                                                             | `model: ({ state }) => anthropic(..)`, asked before each request                                               |
| a shape in the prompt, checked in `after`                                                                                          | `output`                                                                                                       |
| `conversation: "open"`                                                                                                             | `conversation: true`                                                                                           |
| `conversation: { until }`                                                                                                          | None                                                                                                           |
| `maxTurns`                                                                                                                         | `limits.turnsPerReply`                                                                                         |
| a token budget in `before`                                                                                                         | `limits.tokensPerRun`                                                                                          |
| `asTool(child, { description, wait: true })`                                                                                       | the child itself in `tools`; it needs a `description`                                                          |
| `asTool` with a `name`, `wait: false` or a pool                                                                                    | None: put what `asTool(..)` gives in `tools`                                                                   |
| no `tools`: all the tools port lists                                                                                               | `tools: "port"`. No `tools` now means none                                                                     |
| `config` with a `Map`, a `Set`, a `Date` or a bigint in it                                                                         | plain data: text, numbers, lists and objects. The hash cannot tell what is in the others, and they are refused |
| `before`, `after`, `show`, `config`, `inference`, `retry`, `compactAtTokens`, `compactor`, `isolation`, `modules`, `gateTimeoutMs` | the same, times in milliseconds as before                                                                      |

A definition's hash changes with these. A run of an agent that is under way goes on under the new definition, from its next message or result on. If it should end as it began, let it end before you move. What is hashed is what you gave `agent`: text, data, the schema of `output`, the source of your functions, and the `approve` of its tools. A new release of this package does not change it. A build does: a bundler or a minifier writes your functions anew, so the same agent run from its source and from a bundle has two hashes. The runs of an agent go on all the same.

## A workflow in code

| Old: a step in `defineWorkflow`                        | New: a line in `workflow({ name, version, input, uses, *run(flow, input) {} })`                      |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `id`, `accepts`, `returns`                             | `name`, `input`, `output`. `version` is new and required                                             |
| `tools: [..]`, and children in steps                   | `uses: [..]`                                                                                         |
| `tool("x", { input })`                                 | `yield* flow.call(x, input)`                                                                         |
| `call(module.ops.x, { input })`                        | `yield* flow.call(module.ops.x, input)`, with the module in `uses`                                   |
| `run(child, { input })`                                | `yield* flow.child(child, input)`                                                                    |
| `compute(fn)`, selectors, `merge`, `firstOf`, `equals` | plain code                                                                                           |
| `when`, `after`                                        | `if`, and the order of the lines                                                                     |
| steps side by side                                     | `yield* flow.all([..])`                                                                              |
| `map(step, { concurrency })`                           | `yield* flow.all(items.map(..), { concurrency })`                                                    |
| `map` with `tolerate`                                  | `yield* flow.all(items.map(..), { tolerate })`, which gives `null` for each that failed              |
| `loop(child, { while, carry })`                        | `for` or `while`                                                                                     |
| `race({ .. })`                                         | `yield* flow.race({ .. })`, which gives the same `{ winner, output }`                                |
| `receive(input, { where })`                            | `yield* flow.receive(input, { where, timeout })`, which leaves the others for whoever waits for them |
| `wait({ forMs })`, `wait({ until })`                   | `yield* flow.sleep("24h")`, `yield* flow.sleep(date)`                                                |
| `send(to, ..)`                                         | None: a tool that sends                                                                              |
| a tool that gives `pending`, to ask a person           | `yield* flow.approve(name, ..)` or `yield* flow.ask(name, ..)`                                       |
| `timeoutMs: 5000`, `retry: { attempts, backoffMs }`    | `{ timeout: "5s", retry: { attempts, backoff: "1s" } }`                                              |
| `onFailure`                                            | `try`/`catch`                                                                                        |
| `compensate`                                           | `undo`, which also runs when a later step fails                                                      |

A run that began in a `defineWorkflow` cannot go on in a function: it stops at a gate named `durable-changed-1`. So let such runs end first. Or keep the old workflow under its old name, as a document given to `load` or as a `plan`, and give the function another name.

## A workflow of steps

| Old                                                                | New: `plan({ name, input }, (p) => output)`                                   |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| `steps: { x: tool("t", { input }) }`                               | `const x = p.call("x", t, input)`                                             |
| `from("steps.x.output.id")`, `from("input.id")`                    | `x.id`, `p.input.id`                                                          |
| `literal`, `object`, `list`                                        | the value itself                                                              |
| `equals`, `firstOf`                                                | `is(x, value)`, `or(x, other)`                                                |
| `merge`                                                            | `merged(a, b)`                                                                |
| `run`, `compute`, `receive`, `send`, `loop`, `race`                | `p.run`, `p.compute`, `p.receive`, `p.send`, `p.loop`, `p.race`               |
| `map(tool("t"))`, `wait`                                           | `p.each(id, items, t)`, `p.wait(id, "24h")`                                   |
| `map(run(child))`, `map(call(op))`                                 | `p.each(id, items, child)`, `p.each(id, items, op)`                           |
| `from("steps.race.output.output")`                                 | `gave(race, "winner")`, in a step whose `when` is `is(race.winner, "winner")` |
| `after`, `when`, `timeoutMs`, `retry`                              | `after: [x]`, `when: is(..)`, `timeout`, `retry`                              |
| `onFailure`, `compensate`, `from("steps.x.error")`, `returns`      | `onFailure: "y"`, `compensate: "y"`, `failureOf(x)`, `output`                 |
| `retry` with `only` or `unless`                                    | None: a stored retry has no codes, and `plan` refuses them                    |
| a child by its name, `pool`, `scheduleToStartMs`                   | `p.run(id, { ref }, input, { pool, startWithin })`                            |
| `loadWorkflow(document, { tools, directors, modules, functions })` | `load(document, { uses: [..], functions })`                                   |
| `loadWorkflow(document, registry, { takesOver })`                  | `load(document, { uses, functions, takesOver })`                              |

A `plan` has the hash of its document, `plan.document()`: the steps and the output. `defineWorkflow` hashes `accepts` and `tools` too. For a workflow already stored with `tools`, say `listsTools: true`. Where the hash is another, a run under way goes on in the plan if the steps it has done, and those it is in, are there with the same ids and kinds; else it stops and asks a person. The format of a stored workflow is unchanged.

No document and no plan has the hash of a `defineWorkflow` with `accepts`, so `previous` does not find the version its runs began in. To have them go on in the new one, name the old hash in `takesOver`: `load(plan.document(), { uses, functions, takesOver: [hash] })`. It is the `directorHash` in the run's `director.resolved`. Nobody is asked then, whether the steps fit or not.

Keep each module in the document for as long as a run waits on its input. Where the new version no longer names the module, the input is refused with `unknown-module`, and the run goes on waiting: nobody is asked.

A tool that no code here stands for, because an MCP server or another `tools` port serves it, is named in `uses`: `load(document, { uses: [{ tool: "list" }] })`. `loadWorkflow` asked for nothing there. A `plan` and a `workflow` take only a `tool` they have: write the step as a document, or a `tool` that calls the server.

In a plan `after: [x]` only orders: a step after one that was skipped still runs. Give it a `when` of its own if it should not. What a step was given is not on its reference: where a document reads `from("steps.x.input..")`, use the value you gave `x`.

## Running

| Old                                                                                   | New                                                                                                                                            |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `runLocal(director, { input })`                                                       | `await run(director, input)`, which gives the output or throws. For gates and events, a `runtime`                                              |
| `createLocalRuntime({ .. })`                                                          | `runtime({ .. })`                                                                                                                              |
| `ports: { logStore, lease, inbox, blobs }`                                            | `stores`                                                                                                                                       |
| `createStoresMemory()`                                                                | `memory()`                                                                                                                                     |
| `ports: { access }`, `ports: { inference }`                                           | `access`, `inference`                                                                                                                          |
| the other `ports`, a module's adapter among them                                      | `adapters`                                                                                                                                     |
| `secrets`, `clock`, `setTimer`, `ids`, `executorId`, `executor`, `integrity`, `spill` | the same                                                                                                                                       |
| `directors: [..]`, `previous: [..]`                                                   | `uses: [..]`; `previous` on the workflow                                                                                                       |
| `onDelta`                                                                             | `for await (const part of chat.send(..))`                                                                                                      |
| `runtime.start(d, { input })`, then `runtime.run(runId)`                              | `const run = await app.start(d, input)`, then `await run.output()` or `await run.settled()`                                                    |
| `runtime.start(d, { trigger })`                                                       | `app.start(d, undefined, { trigger })`                                                                                                         |
| `start` that does not begin to work                                                   | `app.operator.start(..)`                                                                                                                       |
| `result.status`, `result.gates`, `result.waitingOn`                                   | the same facts from `run.settled()`: `status`, `gates`, `waitingOn`                                                                            |
| `runtime.answer(gate, { decision: "approved" })`                                      | `gate.approve()`, `gate.deny(why)`, `gate.answer(anything)`. They come back once the answer is written                                         |
| `runtime.gates({ runId })`                                                            | `run.gates()`                                                                                                                                  |
| `runtime.send(runId, text)`, then `run`, then `reply`                                 | `await chat.send(text)`                                                                                                                        |
| `runtime.push(runId, input)`                                                          | `run.push(input)`: waits until it is taken, and gives the event. An id given before gives the first event. `{ wait: false }` is the old `push` |
| `runtime.cancel(runId, { reason })`                                                   | `run.cancel(reason)`; `run.stop(reason)` also undoes, in a workflow function                                                                   |
| `runtime.events`                                                                      | `run.log()`, what has happened so far; `run.log({ stored: true })` as it is stored                                                             |
| `runtime.watch`                                                                       | `run.events()`, which goes on as it happens                                                                                                    |
| `delete(runId)`, `bytes(runId).open(source)`                                          | `run.delete()`, `run.bytes(source)`                                                                                                            |
| `logStore.listRuns({ labels })`                                                       | `app.runs({ labels })`: runs that no other started, all of them                                                                                |
| `fork`, `erase`                                                                       | `app.operator.fork(..)` and so on: the old runtime, or a hub's client                                                                          |
| `LocalError`, `HubError`, `failure.code`                                              | `Failed` and its `code`, from both and from `operator`; `isFailed(error, ..codes)`                                                             |

A few things look different and are not wrong:

- An agent without tools no longer lists any, so its log has two events fewer. Numbers of events in your tests may shift by two.
- `push` waits, so what your program prints after it may come one event later.
- To replace one store, spread the others: `runtime({ stores: { ...memory(), logStore } })`.
- `runSidecar` stays in `core-adapter-kit`. The tool it runs is a `tool`.
- Where a person answers just after a restart, the log may have `input.answer` before `outcome.access.decide`, and no longer after `intent.tools.run`. The events are the same.
- An adapter that a version in `previous` needs and does not have is refused as the runtime is made, or as a run is started.
- Give `integrity` with the same key as before, here and to a `hub`. Without it a run that was sealed goes on unsealed, nothing warns of it, and its log no longer verifies from there on.
- A run whose values were erased throws `erased` where the old runtime gave an empty output.

## Testing

| Old                                                             | New                                                                            |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `createLocalRuntime({ script: [..] })`                          | `testRuntime({ replies: [..] })`                                               |
| `callTool("refund", args)`                                      | `refund.calls(args)`, or `calls("refund", args)` where no `tool` stands for it |
| `createInferenceScripted({ script })` for a runtime or a worker | `scripted([..])`                                                               |
| `say(text, { usage, thinking })`                                | `says(text, { usage, thinking, calls })`                                       |
| `{ code, message, retryable }` in a script                      | `new Failed({ code, message, retryable })`                                     |
| `virtualTime()`                                                 | `app.pass("24h")`                                                              |

## A service

| Old                                                                                         | New                                                                                                             |
| ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `createHub({ ports, tokens })` and `Bun.serve`                                              | `hub({ stores, operators, workers, port })`                                                                     |
| `tokens.operator: [{ id, token }]`                                                          | `operators: { id: { token } }`                                                                                  |
| `tokens.executor: [{ id, token, serves, spawns }]`                                          | `workers: { id: { token, serves } }`: it may start what it serves                                               |
| `createWorker({ endpoint, token, directors, ports })`                                       | `worker({ hub, token, uses, access, adapters })`                                                                |
| its `concurrency`, `backoffMs`, `claimWaitMs`, `lingerMs`, `codec`, `transport`, `insecure` | the same                                                                                                        |
| its `onError`                                                                               | `onWarning`, told in words; an `onError` that is given is still called in its place                             |
| an executor with `leaseTtlMs`                                                               | `lease: "30s"` on a worker or a runtime                                                                         |
| `createHubClient({ endpoint, token })`                                                      | `connect({ hub, token })`, with a runtime's calls; the client itself is its `operator`                          |
| its `insecure`, `ca`, `pin`, `fetch`                                                        | the same, on `connect`                                                                                          |
| nobody listens for signals                                                                  | `hub` and `worker` close on SIGTERM and SIGINT, and do not end the process. `signals: false` leaves that to you |
