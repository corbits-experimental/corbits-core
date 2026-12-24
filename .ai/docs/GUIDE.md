# A guide to Interchange

> Non-normative. This page explains; it binds nothing. Every requirement is a
> rule record, printed in full on the pages under [spec/](spec/CONFORMANCE.md)
> and shown by `bun run spec show <id>`. Where this guide touches a
> requirement it links the rule.

Interchange is a protocol for running durable, auditable, portable agents on
top of swappable adapters. A run of an agent or a workflow is a log of events.
What the run is doing, who it waits for and what it cost are read from that
log. Any process that holds the run's lease can pick the run
up where the log says it stands.

## The pieces

**Run.** One execution of an agent or workflow, named by a run id and defined
entirely by its log. A run starts, takes inputs, calls ports, and ends
completed, failed or cancelled.

**Log.** The append-only, strictly ordered sequence of events of one run. No
event is ever changed or removed once written
([log.append.only](spec/common/log.md#log.append.only)). Every event has the
same envelope: the format version, the run, a sequence number, an id, a time,
who appended it, what caused it, its kind and its data
([event.envelope](spec/common/event.md#event.envelope)). Events come in four
classes:

- a _decision_ records something the director decided: a step started, a turn
  appended, the run completed;
- an _intent_ records a call the executor is about to make of a port;
- an _outcome_ records what the port answered for an intent;
- an _input_ records something that arrived from outside: a message, a
  signal, an answer to a gate, a cancel.

**Director.** The decision function a run executes, and what an agent or
workflow definition compiles to. Given the run's state and one cause (an
outcome or an input), it answers commands: append these decisions, issue
these intents, complete, fail. It never touches a port, and it answers the
same for the same log ([director.decide.pure](spec/roles/director.md#director.decide.pure)).
The SDK's `agent` and `workflow` build directors.

**Executor.** What drives a director over the ports. It holds the run's
lease, reads the log, folds it to a state, asks the director, appends what the
director decided and calls the ports the intents name. It keeps nothing it
cannot rebuild from the log
([exec.keeps.rebuildable](spec/roles/executor.md#exec.keeps.rebuildable)), so
a fresh executor reaches the same place as the one that crashed.

**Node.** One operator's deployment: a hub, its workers and its stores, or in
a test a local runtime in one process. A node supplies the ports, holds the
stores and leases, starts runs, carries out the duties the log asks of the
world outside a run (starting children, passing cancels, firing timers),
signs its events and authenticates its callers. It takes any executor a
factory makes ([exec.factory](spec/reference/protocol.md#exec.factory)).

**Hub.** A node served over HTTP: a door that authenticates every call, a
control plane that starts runs and routes inputs, and workers that claim and
execute runs. It keeps no database; what it serves it folds from logs.

**Ports and adapters.** A port is an interface for one capability. There are
twelve: the four storage ports (log store, lease, inbox, blob store), and
crypto, integrity, access, secrets, inference, tools, isolation and
messaging. An adapter is a package that implements one port and can replace
any other adapter for it. Six ports are _driven_: the executor calls them
because an intent says so, and each call carries the run and intent it serves
([port.ops.context](spec/roles/adapter.md#port.ops.context)).

**Reader.** Anything that reads a log, in any language, and folds its views.
A reader in another language follows a short procedure
([reader.read](spec/roles/reader.md#reader.read)).

## More of the vocabulary

- An intent with no outcome is **in flight**. Recovery gives each one an
  outcome before anything new is decided.
- A **gate** is a point where a run waits for a person, or for something
  outside it, to approve a call or supply a result. Whoever answers, the
  answer has one shape, a `GateAnswer`
  ([gate.answered-by](spec/common/gate.md#gate.answered-by)).
- A **child** is a run another run started. The node starts it, passes
  cancels down and reports its end back as an input; a child never outlives
  the parent that owes it
  ([child.owed.no-outliving](spec/roles/node.md#child.owed.no-outliving)).
- A **module** adds kinds of its own to a run's log, with their shapes, ops
  and a reducer, and the kernel runs none of its code
  ([module.promise.no-code](spec/common/module.md#module.promise.no-code)).
- A value too large to keep in an event goes to the run's **blob store**, and
  the event names it by hash; the node decides what spills
  ([blob.spill.threshold](spec/roles/node.md#blob.spill.threshold)).
  Erasing a run removes those values and leaves the log, which records what
  was erased ([erase.run.signature](spec/reference/protocol.md#erase.run.signature)).
- An **integrity scheme** chains each event to the one before it and, given a
  key, signs it. The node seals at its door; an executor sends its events
  bare ([integrity.seals.node-only](spec/roles/node.md#integrity.seals.node-only)).
- A **principal** is whoever the node authenticated: a person, a service, the
  operator, a party. A **name** is typed by a person (a director's ref); an
  **id** is minted by a machine.

## Who calls whom

```
            client (start, push input, read views)
               |
               v
   +---------------------- node / hub -----------------------+
   |  door: authenticates every call                         |
   |  duties: children, cancels, timers                      |
   |                                                         |
   |  startRun --append run.started--> log store             |
   |  pushInput ----------------------> inbox                |
   +---------------------------------------------------------+
               |  claims a run (hub) or calls run(runId) (local)
               v
           executor ---- acquire / renew / release ----> lease
               |    ---- append / read --------------> log store
               |    ---- pull / ack -----------------> inbox
               |    ---- put / get ------------------> blobs
               |    ---- driven calls ---------------> inference, tools,
               |                                      isolation, messaging,
               |                                      access, secrets
               v
           director  (pure: state + cause -> commands; calls nothing)
```

The node appends exactly `run.started` and the executor holding the run
appends everything after it
([log.append.single-writer](spec/common/log.md#log.append.single-writer)).
The stores never call each other, and the log store never sees the lease
port: it learns which lease is current from the appends it is sent.

## One run, end to end

Take the golden log `agent-tool-call` in the conformance corpus: an agent
with a weather tool is asked about the weather in Paris. It has fifteen
events.

1. **The node starts the run.** A client asks for a run of the director
   `weather` with a message. The node acquires the run's lease, appends
   `run.started` alone at sequence 1 with the trigger in its data, and
   releases the lease unfinished so an executor will take the run up.

2. **An executor takes the run.** It acquires the lease (another holder
   answers `busy`, [exec.lease.busy](spec/roles/executor.md#exec.lease.busy))
   and then fences: an append with no events, which makes its lease the
   current one and shuts out any earlier holder. Nothing else is written or
   called under that lease until the fence is answered
   ([exec.order.fence-first](spec/roles/executor.md#exec.order.fence-first)).

3. **The first decision.** A log that is only `run.started` gets the
   `started` decision. Its batch opens with `director.resolved` (seq 2),
   which records which version of the director the run is under, then the
   user's turn (seq 3) and an intent to call inference (seq 4). A cause and
   the decisions made for it go in one atomic append
   ([log.append.cause-batch](spec/roles/executor.md#log.append.cause-batch)),
   so a log never holds a cause without what was decided about it.

4. **The call.** Only once the intent is in the log does the executor call
   the inference port ([intent.order](spec/roles/executor.md#intent.order)).
   Its answer is the outcome (seq 5). The director, asked about that
   outcome, appends the model's turn, the usage, and an intent to run the
   tool (seqs 6 to 8), again in one batch.

5. **The tool and the second turn.** The tool runs (outcome at seq 9), the
   director appends the tool result as a turn and asks inference again
   (seqs 10 and 11), the model answers (seq 12), and the director appends the
   final turn and usage (13, 14).

6. **The end.** The director answers `complete`, and the executor appends
   `run.completed` (seq 15). Nothing is in flight, so the run is `done`; the
   executor releases the lease clean.

Every view of this run, its conversation and its cost among them, is a pure
fold of those fifteen events. A reader in Go computes the same views from the
same file, and the corpus pins the answers.

Now suppose the executor had crashed after appending the intent at seq 8 and
before the tool answered. The next executor that takes the run reads the log,
finds an intent with no outcome, and recovers it: an operation its port
declares idempotent is called again
([intent.recovery.reissue](spec/roles/executor.md#intent.recovery.reissue));
any other is recorded `interrupted`, and the director decides what to do
about it ([intent.recovery.interrupted](spec/roles/executor.md#intent.recovery.interrupted)).
Inputs work the same way: one pulled from the inbox is appended before it is
acked, so a crash in between loses nothing
([exec.input.acked](spec/roles/executor.md#exec.input.acked)).

## The executor's loop, and why its order is free

The reference executor works through a run in seven steps: read, resolve the
director, acquire the lease, fence, start, recover, decide. That procedure is
printed as data on the reference page
([exec.run](spec/reference/protocol.md#exec.run)), and it is one possible
implementation. What another executor is held to is what an observer can see:
the exact log, the content of every call, result and release, and a short,
closed list of orderings across ports, each of which names the defect it
prevents (the `exec.order.*` rules on the executor's page, and the rules
above). How many reads it makes, in what order it starts one batch's
calls, how often it renews: those are its own.

The reference node works the same way: each of its tasks is a pure verdict
over facts and a driver that makes the store calls
([node-task.drive](spec/reference/protocol.md#node-task.drive)), so what it
decides is pinned as rows and how it calls the stores is its own.
Where the order across stores is the point, a rule says so: a deleted run's
content goes before its log
([erase.delete-run.order](spec/roles/node.md#erase.delete-run.order)).

## The log store's append, as a procedure

The log store is the smallest whole example of how a rule is written down. Its
`append` is one procedure record
([port.log.append](spec/roles/log-store.md#port.log.append)): check the
request, answer by a precedence table, write all of the batch or none. The
precedence is one rule with ordered cases: a retry already in place succeeds;
a lower lease is `LeaseLost`; an empty append fences; a stale `expectedSeq` is
`SequenceConflict`; an id held elsewhere is `DuplicateEvent`
([log.append.answers](spec/roles/log-store.md#log.append.answers)). Each case
has a key, and a conversation row cites the case it shows as
`log.append.answers#sequence-conflict`.

## Durable functions

There are two ways to write a workflow, and they are different things. A
workflow of steps is a document: a set of steps, their order, and what each
reads, all of it data
([sdk.workflow.decision-data](spec/roles/sdk.md#sdk.workflow.decision-data)).
It can be drawn, checked and hashed before it runs. A durable function is
ordinary code, with the language's own `if`, loops and `try`, and only running
it says what comes next. When the program knows the steps, write the function;
when they are stored, edited or generated, the document (Rust:
`DocumentBuilder`). In the log, a durable function's run declares the module
`durable` ([durable.run](spec/roles/durable.md#durable.run)).

In TypeScript it is the `run` of a `workflow`, a generator that waits at
`yield*`:

```ts
*run(flow, { id, cents }) {
  const undo = () => flow.call(refund, { order: id });
  const paid = yield* flow.call(charge, { cents }, { undo });
  yield* flow.call(pack, { order: id });
  return paid;
}
```

The [SDK's guide](../../packages/sdk/GUIDE.md) teaches both forms.

**Replay.** The function is run again from its start in every decision. A step
the log holds as settled answers at once, and the function is handed such
answers in the order they settled
([durable.order](spec/roles/durable.md#durable.order)), so a race has the same
winner every time. What it does after the last is new and recorded. So it reads
no clock, random number or file but through steps. An engine may
keep the function where it stands and run it on
([durable.runs.kept](spec/roles/durable.md#durable.runs.kept)); the log is the
same.

**Doubt.** A call that timed out, or whose port broke, may have gone through:
it is in doubt ([durable.doubted](spec/roles/durable.md#durable.doubted)). It
is tried again only where marked `idempotent`
([durable.retry.when](spec/roles/durable.md#durable.retry.when)), and is owed
its undo though the function went on.

**Undo.** A step may carry the call that takes it back. Once the function fails
or is stopped, those owed run from the log alone, last step first
([durable.undo.order](spec/roles/durable.md#durable.undo.order)). The undo of a step in doubt waits for the answer first
([durable.undo.waits](spec/roles/durable.md#durable.undo.waits)). `outputAs`
hands the undo what the step gave
([durable.undo.output](spec/roles/durable.md#durable.undo.output)). A function
may take back one step and go on, with `yield* flow.undo(step)`
([durable.undo.asked](spec/roles/durable.md#durable.undo.asked)); one that
returns meanwhile lets go of that undo.

**Changed code.** While it catches up, the function is held against its log.
One that no longer fits parks the run and asks a person
([durable.changed.parks](spec/roles/durable.md#durable.changed.parks)): the
gate's `parked` marks it
([director-version.parked](spec/common/director-version.md#director-version.parked)).
It is tried again on approval, or once other code is deployed
([durable.changed.tried](spec/roles/durable.md#durable.changed.tried)). Each
park opens a gate of its own. Drain the workers on old code first, for one
may take the run back.

A step in the log goes on by it, whatever the new code carries
([durable.step.refused.held](spec/roles/durable.md#durable.step.refused.held)).
An attempt or undo to come needs its module or child, else fails with
`not-carried`
([durable.retry.not-carried](spec/roles/durable.md#durable.retry.not-carried)).

**Stop or cancel.** A stop ends the function and undoes what it did
([durable.stop](spec/roles/durable.md#durable.stop)). Its children are stopped
too, and waited for
([durable.stop.children](spec/roles/durable.md#durable.stop.children)). A
cancel ends the run at once and undoes nothing
([durable.cancel](spec/roles/durable.md#durable.cancel)); a reader can still
say what is owed
([durable.read.owed](spec/roles/durable.md#durable.read.owed)).

## A workflow document that changes

Hold the earlier version in `previous`, and its runs end under it. Else they
go on under the new one unasked, changed prompts and tools too. A run that did a step now gone, or is in one now of another
kind, waits for a person
([sdk.workflow.changed.parks](spec/roles/sdk.md#sdk.workflow.changed.parks)),
unless `takesOver` names the version's hash. Leave to start a child is
for one address
([sdk.workflow.changed.child-address](spec/roles/sdk.md#sdk.workflow.changed.child-address)).

## How the specification is kept

There are no hand-written specification documents. The source of truth is:

- **Rule records**: one JSON line per rule in
  `packages/protocol/src/conformance/rules/<dir>/<area>.jsonl`. A rule has an
  id, the role it binds, a level (`must` or `may`), whether it binds every
  implementation (`protocol`) or only describes this TypeScript one
  (`reference`), and its statement: one sentence, a cases table, a list of
  steps, or the exported type that states it. It may carry a short `why`,
  `unchecked` when no row shows it yet, saying what is missing, and
  `unobservable` when no finite check could show it, saying why.
- **Rows**: language-neutral data in `packages/protocol/src/conformance/`,
  each citing the rules it shows. The manifest lists every file.
- **Checks in TypeScript**: suite cases and bun tests whose titles end with
  the ids they show.
- **`spec/lock.json`**: a fingerprint of each rule's statement and the checks
  that cite it. Change a rule's statement and every check citing it goes
  stale until someone looks and confirms.
- **`spec/roles.json`**: each role's one-sentence purpose, the paths that
  implement it, and what to run.

The pages under `.ai/docs/spec/` are generated from those and committed so
they can be read on the web: one page per role (`roles/`), one per area of
the rules every role keeps (`common/`), one per package for the reference
facts (`reference/`), and [CONFORMANCE.md](spec/CONFORMANCE.md) with the two
pages a testee is written from, [SUBJECTS.md](spec/SUBJECTS.md) and
[CONVERSATIONS.md](spec/CONVERSATIONS.md). Each rule
prints in full exactly once, under an anchor that is its id, and as a
one-line link anywhere else. A rule's line reads
`<id> · MUST|MAY · <grade> — <statement>`, where the grade says what checks
it: `rows` (language-neutral data), `unobservable`, `types` (an exported type
states it), `ts` (TypeScript checks only) or `unchecked`.

## Finding and changing a rule

Do not read the generated pages whole. Ask the CLI, which reads the records:

```sh
bun run spec for packages/adapters/lease-sqlite/src/lease.ts  # roles, commands, rules
bun run spec show log.append.answers#duplicate                # one rule in full
bun run spec role executor                                    # one line per rule
bun run spec ls exec.order                                    # by id prefix
bun run spec grep 'fenc'                                      # by text
bun run spec rows log.append.answers#sequence-conflict        # the rows citing it
bun run spec impact log.append.answers                        # what a change reaches
```

To change a rule:

1. `bun run spec impact <id>`: the rules that mention it, the files that use
   its type, the checks citing it and what to run.
2. Edit the one JSON line. Keep `says` and `why` to one sentence each, at most
   40 words, with no section numbers or document names: name another rule
   as `r[id]`.
3. Run the checks that cite it, then `bun run spec confirm <id>` once you have
   looked at each and it still shows the rule.
4. `bun run spec build` rewrites the pages; `bun run spec check --touched`
   reports what your change broke; `bun run check` before you are done.

To rename a rule, `bun run spec rename <old> <new>` rewrites every citation
and keeps the old id in `was`, so one written elsewhere still resolves.

A new requirement starts as a new rule record. If nothing checks it yet, give
it `unchecked` with the reason; the gate refuses a `must` rule with neither a
check, a type nor a reason. A protocol `must` rule that no row shows is owed
one: `spec/owed.txt` lists them, and the list only shrinks.

## Running conformance

The corpus needs no TypeScript to read. Start at the manifest, validate each
row against its schemas, ask your implementation of the row file's subject
for its answer to `given`, and match it against `answer`: a refusal by its
code only, an object key by key, a list in the order its expectation declares.
Write a report of one JSON line per row.

[SUBJECTS.md](spec/SUBJECTS.md) says what each subject is given and answers,
and [CONVERSATIONS.md](spec/CONVERSATIONS.md) what a testee that holds a
conversation is asked over stdio: the calls, the fixtures and the faults.

```sh
bun run conformance:rows                                     # the reference, in process
bun run conformance:rows --testee "<your command>"           # another language over stdio
bun run conformance:go                                       # the Go runner
bun run conformance:spikes                                   # the Go, Rust and C++ implementations
```

[CONFORMANCE.md](spec/CONFORMANCE.md) has the manifest's families, the full
matching rule, the stdio protocol a testee speaks, and the portable share for
each role: the fraction of its observable protocol `must` rules that
language-neutral data shows rather than TypeScript alone. Raising that share is how the
specification becomes something any language can run.
