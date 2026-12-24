# Corbits Core

Corbits Core provides all the components you need to take any agentic application from prototype to production in any environment.

## Current status

Corbits Core is currently an experimental project. As such, the following things will keep improving:

- README.md prose outside of this one is still generated
- Every observable protocol rule is now checked by language-neutral data. The TypeScript implementation passes all of it; the Rust, Go and C++ implementations pass every row in their scope, which leaves out the hub, the SDK and the outside-service adapters ([read more here](#protocol-specification-and-conformance-testing))
- Though the main goals and outcomes of the experiment have been achieved, the code still needs review, cleanup and further strengthening
- Core in Rust (`rust/corbits-core`) has no hub, SDK or adapters yet, and the spikes (the C++ and Go implementations of the protocol) are partial in nature and need lots of love; the C++ one is an executor's core and has no node
- Examples, though minimalistic, are still not fully curated and edited
- Documentation does not exist outside the human written [proposal documentation](#proposal-documentation)

## What can Core do for you?

The philosophy behind Core is to _make the simple easy, while making the complex possible_, while getting out of your way as much as possible. This means that a simple agent can be written in just a few lines of code.

### Capabilities

At its full capacity, Core offers you a way to implement the following properties for your agents:

- **Isolation** - each agent can run in a sandbox
- **Security** - secrets are encrypted and strictly bound to the agents allowed to use them.
- **Durability** - Core is built to be resilient and easily recover from shutdowns, crashes and interruptions.
- **Strict permissioning** - agents can only do what is explicitly allowed by a policy.
- **Auditability** - everything an agent does is stored in an auditable log.
- **Human in the loop workflows** - approval gates allow humans to be in control at critical junctions in an agentic workflow.

### Unique strengths due to Core's architecture

Because Core is a protocol first, it achieves some properties that set it apart from other agentic frameworks:

- **Language neutral** - you can mix multiple programming languages and runtimes that all speak the same [protocol](#protocol)
- **Deterministic replay** - a run is a fold over its log, so any run can be replayed exactly, for debugging or after a crash
- **Forkable runs** - you can branch a run from any point in its history and try a different path
- **Testable without infrastructure** - directors are pure functions, so you can test an agent's decisions without mocks, models or a network
- **Swappable backends** - [ports](#ports) isolate every external dependency, so you can change model providers, stores or policy engines without touching agent code
- **Verifiable conformance** - any implementation can run [the spec](#protocol-specification-and-conformance-testing) as a black box and show that it behaves like the reference
- **Same agent, anywhere** - the same director runs in-process locally, on a hub or across workers, and the [C++ spike](spikes/cpp/) is sized for a microcontroller
- **Safe evolution** - directors are versioned by hash, so long-running agents can upgrade without corrupting runs already in flight
- **Erasure with integrity** - values can be erased from a run without breaking its log or its audit trail

## Architecture

### Protocol

Corbits Core is built around a **protocol-first and [language-neutral](#protocol-specification-and-conformance-testing) approach**. The protocol is **deterministic and replayable**, allowing for an implementation to be built in any programming language.

It rests on the following ideas:

- **The log** - The entire state is an immutable append-only log of events.
- **The reducer** (`reduce(state, event) → state`) - The log's events can be folded into a snapshot of the state. Folding the same events always gives the same state. That property is what makes a run replayable, inspectable and recoverable after a crash.
- **The director** (`decide(state, cause) -> command`) - A director describes agent behavior through a decision function: given the current state and the cause that just arrived, it returns commands. The same log always leads to the same decisions.
- **The executor** - The executor is a runtime that creates a loop between the above otherwise pure and immutable components. It reads the log, folds it into a state, asks the director for decisions, records the resulting commands in the log, interacts with the outside world through ports and appends outcomes of such interactions as the next cause.
- **Ports** - Ports are where the outside world comes in. Each port is an interface that supplements the data-only protocol built around pure functions with inputs and behaviors from the outside. Ports define an interface that must be implemented by an adapter. See [Ports](#ports) for the full list.

```mermaid
flowchart TD
    log["<b>Log</b><br/>append-only events"] -->|fold| state["<b>Reducer</b><br/>RunState"]
    state --> director["<b>Director</b><br/>decide(state, cause)"]
    director -->|commands| executor["<b>Executor</b>"]
    executor -->|appends| log
    executor -->|issues intents| ports["<b>Ports</b>"]
    ports -.->|outcomes| executor
    ports --> adapters["<b>Adapters</b><br/>backends"]
```

### Ports

There are three types of ports.

#### Run substrate (the executor runs on these)

- **logStore** — provides storage for the log
- **lease** — guarantees that there is only one concurrent writer to the log by giving ownership to a specific executor
- **inbox** — queues inputs from outside until the executor pulls and acknowledges them

#### Driven ports (a director reaches these by issuing intents)

- **inference** — calls a language model
- **tools** — lists and runs the tools available to the agent
- **messaging** — sends messages to the outside world
- **access** — makes policy decisions: whether an action is allowed
- **secrets** — resolves credentials and seals them so only their recipient can open them
- **isolation** — runs tool calls in a sandbox that can use sealed credentials

#### Supporting ports

- **crypto** — handles keys, signatures and sealed envelopes
- **blobs** — stores binary content

### Simple example

Below is a real simple agent that has a weather tool exposed to it and uses Anthropic inference to talk about today's weather.

```typescript
import { agent, anthropic, run, tool, type } from "@corbits-experimental/core";
// your own code that calls a weather forecasting service
import { getForecast } from "./forecast.ts";

const weather = tool({
  name: "weather",
  description: "Today's weather in a city.",
  input: type({ city: "string" }),
  run: ({ city }) => getForecast(city),
});

const forecaster = agent({
  name: "forecaster",
  // The key is read from ANTHROPIC_API_KEY.
  model: anthropic("claude-sonnet-5-5"),
  instructions: "Answer questions about the weather with the weather tool.",
  tools: [weather],
});

// e.g. "Yes, bring one: rain until evening."
console.log(await run(forecaster, "Do I need an umbrella in Lisbon?"));
```

The [guide](packages/sdk/GUIDE.md) goes on from here, one step at a time: conversations, approvals, workflows, restarts and several processes. If you come from version 0.48, [MOVING.md](packages/sdk/MOVING.md) names the new form of everything you used.

You can find more examples in the [`examples/`](examples/README.md) folder.

## The repository

```
├── packages/
│   ├── protocol/      ← events, log rules, ports and the conformance suites
│   ├── executor/      ← reference implementation of the executor in TypeScript
│   ├── sdk/           ← `core`: agents, tools, workflows and the runtime that runs them
│   ├── service/       ← `core-service`: a hub, workers and a client in a few lines
│   ├── hub/           ← the control plane: serves work and the ports over HTTP
│   ├── client/        ← typed client of the hub's operator routes
│   ├── adapter-kit/   ← shared code for adapters
│   └── adapters/      ← adapters for the various ports
├── apps/
│   ├── hub/           ← deployable hub for multi process setups
│   └── worker/        ← deployable worker for multi process setups
├── rust/
│   ├── corbits-core/  ← Core in Rust: the protocol, an executor and a node
│   └── corbits-fn/    ← the crate a workflow's function in Rust is written with
├── spikes/            ← spikes for implementations of the protocol in various programming languages
│   ├── go/            ← the protocol in Go, written from the spec
│   └── cpp/           ← the protocol in C++20, sized for a microcontroller
├── examples/
└── tests/             ← boundary, replay, hub and end-to-end tests
```

### Protocol specification and conformance testing

Corbits Core aims to make it easy to build agents in any programming language. Therefore it is a foundational requirement that any implementation can be easily tested for conformance to the protocol.

The above is achieved by structuring the spec as a data-first set of rules that live in [`packages/protocol/src/conformance/rules/`](packages/protocol/src/conformance/rules/).

Each rule gets a unique `id`, which is then linked in a manifest to one of multiple types of conformance tests.

```mermaid
flowchart TD
  rules["<b>Normative rules</b>"] -->|expressed as| corpus["<b>Executable specification</b><br/>(language-neutral data)"]

  corpus --> manifest["<b>Manifest</b><br/>indexes every case: kind, schema, subject"]

  manifest --> rows["<b>Per-case</b>"]
  manifest --> whole["<b>Whole-log</b>"]

  rows --> pure["<b>Pure functions</b><br/>input -> fn() -> output"]
  rows --> stepped["<b>Transcripts</b><br/>multi-step call/reply exchanges"]
  rows --> scenario["<b>Scenarios</b><br/>entire runs of an executor"]
  rows --> adapter["<b>Contracts</b><br/>adapter behaviour toward providers"]

  whole --> golden["<b>Projections</b><br/>views an event log must produce"]
  whole --> states["<b>Folds</b><br/>run state an event log must reduce to"]

  manifest -.->|verifies conformance| testee["<b>Any implementation</b><br/>in any language can be tested against the manifest as a black box"]
```

Since the protocol is designed around pure functions and a single source of truth auditable log, conformance testing is simply a matter of confirming that the same inputs produce the same set of outputs.

Explicit linking between rules and tests allows maintainers to reason about protocol test coverage, implementation correctness, and rule redundancy.

#### Current status

If you look around the repository you'll notice that this is still work in progress.

As of the time of writing this README, all 1,674 of the protocol's observable MUST rules are checked by the language-neutral spec. Rules no finite test can observe, and rules that only describe this TypeScript implementation, are recorded as such and not counted. See [CONFORMANCE.md](.ai/docs/spec/CONFORMANCE.md) for the per-role breakdown.

## Running examples

You can find a full list of examples in the [examples/README.md](examples/README.md) file. All the examples can be run directly:

```sh
bun examples/01-agents/01-hello.ts
```

## Proposal Documentation

A proposal written for people previously failiar with Interchange (the inspiration and base on which Core was built) is available under the `rfc/` folder. It describes in more detail the various architectural decisions behind Core and details its departures from the original Interchange design.
