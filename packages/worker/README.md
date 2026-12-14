# @corbits-experimental/core-worker

A worker: a process that runs an executor and claims its work from a hub. It asks the hub's
`POST /work/identity` who its token is, then `POST /work/claim` for runs
of the directors it holds, runs each with an
executor (bounded concurrency). Its claim waits at the hub for work
(`claimWaitMs`), so a run started or sent an input is taken as soon as the
hub sees it, with no polling interval. Its
log store, lease and inbox are the HTTP adapters to the hub; it never
touches a database and does no node duty of its own: the hub starts
children, reports their ends and fires timers. Like
`@corbits-experimental/core-local` it is a composition layer: it imports the protocol, the
executor, the adapter kit and adapters, and nothing in `packages/` imports
it. `apps/worker` wires it from environment variables.

A hub and a worker in one process, each reaching the hub through
`hub.connect(token)`, and the hub's client
([the hub's pages](../../.ai/docs/spec/roles/hub.md)) to start a run and follow it;
across processes `endpoint` is the hub's, `https:` or `wss:` unless the
hub is on loopback, and `fetch` the global one:

```ts
import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import { createLeaseMemory } from "@corbits-experimental/core-adapter-lease-memory";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import { createInferenceScripted } from "@corbits-experimental/core-adapter-inference-scripted";
import { createHubClient } from "@corbits-experimental/core-client";
import { createHub } from "@corbits-experimental/core-hub";
import { defineAgent } from "@corbits-experimental/core";
import { createWorker } from "@corbits-experimental/core-worker";

const agent = defineAgent({ id: "hello", systemPrompt: "Be brief." });
await using hub = createHub({
  ports: {
    logStore: createLogStoreMemory(),
    lease: createLeaseMemory(),
    inbox: createInboxMemory(),
  },
  tokens: {
    operator: [{ id: "op", token: "op" }],
    executor: [{ id: "worker-1", token: "ex", serves: ["hello"] }],
  },
});
await using worker = createWorker({
  ...hub.connect("ex"),
  directors: [agent],
  ports: { inference: createInferenceScripted({ script: ["Hello!"] }) },
});

const client = createHubClient(hub.connect("op"));
const runId = await client.start("hello", { input: "hi" });
// Each event's `actor` names the executor that appended it.
const actors = new Set<string>();
for await (const event of client.stream(runId)) {
  actors.add(event.actor.executorId);
}
console.log([...actors]); // ["hub", "worker-1"]
console.log((await client.view(runId, "status")).status); // "completed"
```

`createWorker(options): Worker` takes:

| option        | default                                                                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `endpoint`    | required: the hub; `https:` or `wss:`, or `http:` or `ws:` on loopback, else refused when made; its scheme picks the transport  |
| `codec`       | `jsonCodec`: how each call is encoded, `cborCodec` the other the hub speaks                                                     |
| `transport`   | the one the endpoint's scheme picks: a `ClientTransport` made for the same endpoint                                             |
| `token`       | required: an executor token for it, whose credential names the executor                                                         |
| `directors`   | required: the directors a run may name, with all they reach through `directors`                                                 |
| `previous`    | none: older versions kept for the runs under them, several of one ref allowed                                                   |
| `ports`       | none but `tools` and `access`: inference, tools, messaging, access, secrets, isolation                                          |
| `concurrency` | 8 runs driven at once                                                                                                           |
| `claimWaitMs` | 20 000: how long a claim waits at the hub for work (capped there at 30 s); 0 polls, `backoffMs` apart                           |
| `backoffMs`   | 250: the pause after a claim that failed, or started nothing when `claimWaitMs` is 0, and before retrying a run                 |
| `lingerMs`    | 0: how long a run at rest keeps its lease, waiting for an input, before it is released; disposing the worker waits a linger out |
| `fetch`       | the global `fetch`                                                                                                              |
| `insecure`    | false: `true` sends the token over plain `http:` to a hub that is not loopback                                                  |
| `ca`          | the platform's: the hub's CA as PEM                                                                                             |
| `pin`         | none: `sha256/<base64>` of the hub certificate's SubjectPublicKeyInfo, checked beside the chain                                 |
| `executor`    | `createExecutor`: the `ExecutorFactory` that makes the executor                                                                 |
| `onError`     | a line on stderr: `(error, runId?)` for what the worker carries on from                                                         |

Each claim sends `directors` and `previous`, the `{ ref, hash }` of every
director they reach, so the hub offers only runs it can resolve and workers
holding different directors, or versions, share one hub. A run under a
version no worker keeps is taken over by the current one: keep the old
version in `previous` on every worker serving the ref to finish its runs on
it. A run it cannot resolve anyway comes back `unresolved` and nothing is
written. A worker takes runs in a pool only when its token's credential
lists the pool (`pools`): the worker names none itself. Each claim asks for as many runs as the worker has room for, and a claim
the hub held and answered empty is made again at once. A full worker does
not claim: it waits for a run to finish first, so the hub may report its
directors unserved meanwhile, which is advice only. An intent for a port not in `ports` fails with a
port-error, but for access: an access policy that allows everything when no
access port is given (access-static's `allowAll`), as `@corbits-experimental/core-local`'s default does (`apps/worker` still
makes its deployer choose one with `ACCESS`). Without `ports.tools` the
worker serves the tools its directors carry (`Director.tools`:
`defineTool`'s, with their handlers), so an agent's tools are given
once, on the agent; a run's call lists and runs only its own director's
(`directorTools`, scoped by the call's `directorRef`), never another's of
the same name; a director offering a tool without a handler is refused when
the worker is created, naming it, unless `ports.isolation` is given to run
it. A module's adapter goes in `ports` under the module's name, and `ports`
is checked as written (`CheckedPorts`): a misspelt port
does not compile. `executor` swaps the executor itself for any
`ExecutorFactory` that passes the protocol's `executorCases`; it is made with the `executorId` `work.identity` answers, the id
the hub names the token's credential by, asked once before the first
claim. Which worker ran what is in the log:
every event's `actor.executorId` is the executor that appended it, the
credential it called with. A run that came back `busy`, `lost` or
`unresolved`, or threw, waits one backoff before it is tried again; one that
came back `refused` is not tried again by that worker,
since no retry of its changes the refusal.

Each claim also says the format the worker writes. It holds no key:
it appends every value inline, and the hub spills and seals what it
appends. The claim, and
every port the worker reaches the hub with, share one transport:
`endpoint`, `insecure`, `ca` and `pin`. A hub that does not read that
format refuses the claim, 409 `unfit`, saying what to change,
so a worker wired wrongly learns it before it holds a run.

`Worker` is `{ stopped: Promise<void> } & AsyncDisposable`. It claims and
runs work from the moment it is created, so `await using` is its whole
life. `stopped` resolves once a disposed worker stops claiming, and rejects
when the hub refuses the worker: any 4xx answer to `work.identity` or a
claim but 408 and 429 (its token, a wrong `endpoint`, a claim the hub calls
`unfit`), which no retry fixes. The worker has then stopped claiming, and
the error names the hub, the status and what to fix (`the hub at
https://hub.test refused this worker (409): this hub reads format 1, and
this worker writes format 2: upgrade the hub before its workers`). Await or handle `stopped`:
left alone, it is the runtime's unhandled rejection. Everything else the
worker carries on from and tells `onError`, by default a line on stderr
(`worker: claim: <message>`, `worker: run <id>: <message>`): a claim the hub
could not answer and a run whose cycle threw, both tried again after
`backoffMs`, and a run it cannot run (`refused (<code>): ...`), left for
another worker. Disposing drains: it stops claiming (aborting a claim in
flight), lets the running cycles finish, and cuts off any still running
after 30 s, as a crash would; the next executor to hold such a run recovers
it from the log. Disposing never rejects.
