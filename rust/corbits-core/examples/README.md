# Examples

Each example is one file that teaches one idea, building on those above it. They
are grouped in chapters, one folder each, numbered in reading order. Read one
top to bottom, and run it by its name, which is its file's without the number:

```sh
cargo run --example hello
```

The examples and the docs refer to one by its chapter and file,
`01-agents/01-hello`.

Every example but the two of `11-a-hub-and-workers` runs offline and prints the
same each time: the model is `Scripted`, the replies it gives, in order. What a
line prints is written beside it, `println!("{x}"); // <what it prints>`, or in
the comment lines right under it where it is long, and under the loop where a
loop prints. A program whose tools print, or that prints in several arms, says
all of it at its top, after `It prints:`. `cargo test --test examples` runs every
example and checks its output against that. Many hold tests of their own, as you
would write them: `cargo test --example approval`.

To add one, write its file, give it an `[[example]]` in the block of its chapter
in `Cargo.toml`, with `test = true` if it holds tests, and link it here. Write it as the others are: a gate is
awaited by `run.gate(..)`, called `gate` where there is one, and answered by it, an agent or a
workflow that has a `DirectorName` is made by it, and what a call takes is given
a name on a line of its own before the call is broken over several.

The documents that `07-workflow-documents` and `19-programs` load are in
[documents](documents).

## 01-agents

| file                                                               | the one idea                                                           |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| [01-hello.rs](01-agents/01-hello.rs)                               | `Agent::new` describes an agent, a `LocalRuntime` runs it              |
| [02-a-tool.rs](01-agents/02-a-tool.rs)                             | `#[tool]` on a function: a tool the agent offers and the run calls     |
| [03-a-tool-fails.rs](01-agents/03-a-tool-fails.rs)                 | an `Err` goes to the model as the tool's error, and the run goes on    |
| [04-what-a-tool-works-on.rs](01-agents/04-what-a-tool-works-on.rs) | `#[with]`: a table, a database or a client that no model sends         |
| [05-a-conversation.rs](01-agents/05-a-conversation.rs)             | `.conversation()`: `send` a message, `settled` until answered          |
| [06-structured-io.rs](01-agents/06-structured-io.rs)               | a struct in, a struct parsed out of the reply                          |
| [07-inference-options.rs](01-agents/07-inference-options.rs)       | `source`, `max_tokens`, `temperature` and `options`, read from the log |
| [08-a-model-of-your-own.rs](01-agents/08-a-model-of-your-own.rs)   | `Inference`: one `async` method is an adapter of a provider            |
| [09-two-models.rs](01-agents/09-two-models.rs)                     | an agent's `source` says which of several models answers it            |
| [10-retries.rs](01-agents/10-retries.rs)                           | a model that fails and may be asked again: `retry` waits and asks      |
| [11-max-turns.rs](01-agents/11-max-turns.rs)                       | `max_turns` fails a model that never stops                             |

## 02-people-in-the-loop

| file                                                                                     | the one idea                                                               |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| [01-ask-a-person.rs](02-people-in-the-loop/01-ask-a-person.rs)                           | `ToolAnswer::ask` opens a gate; what a person answers is the call's result |
| [02-choices-and-an-attachment.rs](02-people-in-the-loop/02-choices-and-an-attachment.rs) | a gate that offers choices, and an answer with an image, by `run.attach`   |
| [03-needs-approval.rs](02-people-in-the-loop/03-needs-approval.rs)                       | `needs_approval`: approve a call, or deny it with a reason                 |
| [04-policy.rs](02-people-in-the-loop/04-policy.rs)                                       | `Access`: one place that says which agent may call which tool              |
| [05-a-gate-nobody-answers.rs](02-people-in-the-loop/05-a-gate-nobody-answers.rs)         | `gate_timeout` refuses a call that nobody answered in time                 |
| [06-cancel.rs](02-people-in-the-loop/06-cancel.rs)                                       | `cancel` a run while a tool works: its `signal` says so                    |

## 03-workflows

A workflow is an `async fn`: each await of its `Flow` is a step in the log. A
file that ends in `-document` is the one before it as data, made with a
`DocumentBuilder`. A document of three steps at once is
`07-workflow-documents/02-document-fan-out`.

| file                                                                                | the one idea                                                                   |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| [01-two-steps.rs](03-workflows/01-two-steps.rs)                                     | `flow.call` one tool, then another with what the first gave; the log it leaves |
| [01-two-steps-document.rs](03-workflows/01-two-steps-document.rs)                   | `DocumentBuilder`: `add` a step, and hand a field of its result to the next    |
| [02-a-prompt.rs](03-workflows/02-a-prompt.rs)                                       | `flow.prompt`, and `read` its reply as a type                                  |
| [02-a-prompt-document.rs](03-workflows/02-a-prompt-document.rs)                     | an agent as the step, and a function of yours that reads its reply             |
| [03-plain-rust-between.rs](03-workflows/03-plain-rust-between.rs)                   | what needs only what the function holds is no step                             |
| [03-plain-rust-between-document.rs](03-workflows/03-plain-rust-between-document.rs) | `compute`: the same as a step, by the name of a function                       |
| [04-a-conditional-step.rs](03-workflows/04-a-conditional-step.rs)                   | an `if` around a step                                                          |
| [04-a-conditional-step-document.rs](03-workflows/04-a-conditional-step-document.rs) | `when` skips a step, and `or` says what to read then                           |
| [05-a-branch.rs](03-workflows/05-a-branch.rs)                                       | `if` and `else`, whose arms do different steps and give one type               |
| [05-a-branch-document.rs](03-workflows/05-a-branch-document.rs)                     | a `when` at the head of each arm, and `or` where they meet                     |
| [06-steps-at-once.rs](03-workflows/06-steps-at-once.rs)                             | `tokio::try_join!`: steps that need nothing of each other                      |
| [07-fan-out.rs](03-workflows/07-fan-out.rs)                                         | `at_most`: a list of calls, three at a time, and what failed beside what came  |
| [08-an-agent-as-a-step.rs](03-workflows/08-an-agent-as-a-step.rs)                   | `flow.child`: a run of its own, by its `DirectorName`                          |
| [08-an-agent-as-a-step-document.rs](03-workflows/08-an-agent-as-a-step-document.rs) | `run`: the same as a step of a document                                        |
| [09-test-a-workflow.rs](03-workflows/09-test-a-workflow.rs)                         | `TestRun`: the test says what each tool answers, and passes the days           |

## 04-workflow-failure

As a document, `03-undo` is `07-workflow-documents/04-document-compensate`.

| file                                                                                           | the one idea                                                                            |
| ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| [01-retry.rs](04-workflow-failure/01-retry.rs)                                                 | `retry`, `longest`, and the codes in `only` and `unless`; a `match` on what still fails |
| [01-retry-document.rs](04-workflow-failure/01-retry-document.rs)                               | `retry`, and `on_failure`: the step that stands in                                      |
| [02-a-tool-says-not-again.rs](04-workflow-failure/02-a-tool-says-not-again.rs)                 | `with_retryable(false)` and `with_retry_after`: the tool knows best                     |
| [03-undo.rs](04-workflow-failure/03-undo.rs)                                                   | `undo`: what a step did is taken back when a later one fails                            |
| [04-idempotent.rs](04-workflow-failure/04-idempotent.rs)                                       | `idempotent`: a call that timed out is made again                                       |
| [05-go-on-without-a-step.rs](04-workflow-failure/05-go-on-without-a-step.rs)                   | `handle` and `flow.undo`: take one step back and go on                                  |
| [06-tell-someone.rs](04-workflow-failure/06-tell-someone.rs)                                   | a message as a tool, saying what failed and why                                         |
| [06-tell-someone-document.rs](04-workflow-failure/06-tell-someone-document.rs)                 | `send` through the messaging port: `Messaging` is one `async` method                    |
| [07-a-step-after-several.rs](04-workflow-failure/07-a-step-after-several.rs)                   | what a step needs is an argument it takes, so an unpaid order never ships               |
| [07-a-step-after-several-document.rs](04-workflow-failure/07-a-step-after-several-document.rs) | `after`: a step runs once all before it are settled and none was lost                   |
| [08-what-it-must-produce.rs](04-workflow-failure/08-what-it-must-produce.rs)                   | the return type says it: an `Option`, or an `Err` where there is nothing                |
| [08-what-it-must-produce-document.rs](04-workflow-failure/08-what-it-must-produce-document.rs) | `output`: a run that skipped the step it needs fails, and says why                      |
| [09-refused-document.rs](04-workflow-failure/09-refused-document.rs)                           | `build` refuses a step that can never run, an output that may be missing, a cycle       |

## 05-workflow-time-and-events

An example that has a `-document` beside it is written twice: as the function
you would write, and as the same workflow for when its steps are to be data.

| file                                                                                                                             | the one idea                                                                       |
| -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| [01-approval.rs](05-workflow-time-and-events/01-approval.rs)                                                                     | `flow.ask` a manager who has a day: yes ships, no and silence undo the reservation |
| [02-a-loop.rs](05-workflow-time-and-events/02-a-loop.rs)                                                                         | a `for` over `flow.child`: an agent tries again until it is short enough           |
| [02-a-loop-document.rs](05-workflow-time-and-events/02-a-loop-document.rs)                                                       | `loop_while`: whether to go on, and with what, are functions it names              |
| [03-one-step-per-item.rs](05-workflow-time-and-events/03-one-step-per-item.rs)                                                   | `at_most`: a step for each item of a list the run is given; one may fail           |
| [03-one-step-per-item-document.rs](05-workflow-time-and-events/03-one-step-per-item-document.rs)                                 | `map`, with `concurrency` and `tolerate`                                           |
| [04-approve-mid-workflow.rs](05-workflow-time-and-events/04-approve-mid-workflow.rs)                                             | a person changes a line between two steps: `read` takes what they said as a type   |
| [04-approve-mid-workflow-document.rs](05-workflow-time-and-events/04-approve-mid-workflow-document.rs)                           | a tool that answers `ToolAnswer::ask` is the step that waits for a person          |
| [05-workflow-of-workflows.rs](05-workflow-time-and-events/05-workflow-of-workflows.rs)                                           | a workflow as a child: `settled` lists the gates of every run below                |
| [05-workflow-of-workflows-document.rs](05-workflow-time-and-events/05-workflow-of-workflows-document.rs)                         | `run` names a document, which the registry holds loaded                            |
| [06-a-wait-and-a-deadline.rs](05-workflow-time-and-events/06-a-wait-and-a-deadline.rs)                                           | `sleep_until` a time, and the `timeout` of a step that fails it                    |
| [06-a-wait-and-a-deadline-document.rs](05-workflow-time-and-events/06-a-wait-and-a-deadline-document.rs)                         | `wait_until`, and `timeout`                                                        |
| [07-a-person-or-a-deadline.rs](05-workflow-time-and-events/07-a-person-or-a-deadline.rs)                                         | `race`: an answer against a day; the loser is let go                               |
| [07-a-person-or-a-deadline-document.rs](05-workflow-time-and-events/07-a-person-or-a-deadline-document.rs)                       | `race`, a `when` on its `winner`, and `send` by a `Messaging` of your own          |
| [08-a-workflow-that-charges-and-waits.rs](05-workflow-time-and-events/08-a-workflow-that-charges-and-waits.rs)                   | a module in a workflow: `call_op` with a `retry`, and `receive` an input           |
| [08-a-workflow-that-charges-and-waits-document.rs](05-workflow-time-and-events/08-a-workflow-that-charges-and-waits-document.rs) | `call_op`, and `receive` with a function that `accepts` one                        |
| [09-the-receipt-for-this-charge.rs](05-workflow-time-and-events/09-the-receipt-for-this-charge.rs)                               | `receive` in a loop, until the receipt is of its own charge                        |
| [09-the-receipt-for-this-charge-document.rs](05-workflow-time-and-events/09-the-receipt-for-this-charge-document.rs)             | the `input` of a `receive`, which its function is given too                        |
| [10-whichever-comes-first.rs](05-workflow-time-and-events/10-whichever-comes-first.rs)                                           | two inputs raced: shipped, or withdrawn and refunded                               |
| [10-whichever-comes-first-document.rs](05-workflow-time-and-events/10-whichever-comes-first-document.rs)                         | `race` of two `receive` steps, and which step beat which                           |
| [11-a-signal.rs](05-workflow-time-and-events/11-a-signal.rs)                                                                     | `flow.signal`: a value sent to the run by name                                     |

## 06-workflow-versions

| file                                                                                | the one idea                                                               |
| ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| [01-does-it-fit.rs](06-workflow-versions/01-does-it-fit.rs)                         | `fits`: whether the log of a run fits the changed code, asked in a test    |
| [02-pinning-across-a-deploy.rs](06-workflow-versions/02-pinning-across-a-deploy.rs) | `previous`: a run that waits across a deploy ends under its own version    |
| [03-a-parked-run.rs](06-workflow-versions/03-a-parked-run.rs)                       | a run no code fits waits at a gate, and goes back once its version is held |

## 07-workflow-documents

A workflow that is data: stored, sent, drawn, or made from settings.

| file                                                                             | the one idea                                                               |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| [01-document-support.rs](07-workflow-documents/01-document-support.rs)           | one stored as JSON: loaded, run, and refused for what is wrong             |
| [02-document-fan-out.rs](07-workflow-documents/02-document-fan-out.rs)           | one kept beside the code, checked by the compiler: three reviewers at once |
| [03-document-loop.rs](07-workflow-documents/03-document-loop.rs)                 | `loop`: an agent tries again until a Rust function is content              |
| [04-document-compensate.rs](07-workflow-documents/04-document-compensate.rs)     | `compensate`: a declined card lets the goods go, and fails the order       |
| [05-document-deadline.rs](07-workflow-documents/05-document-deadline.rs)         | `race`: an editor's answer against a day                                   |
| [06-document-per-customer.rs](07-workflow-documents/06-document-per-customer.rs) | `DocumentBuilder`: steps made in a loop, and a stored document changed     |

## 08-durability-and-audit

| file                                                                                               | the one idea                                                                             |
| -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| [01-the-log-is-the-run.rs](08-durability-and-audit/01-the-log-is-the-run.rs)                       | `events` of a run, and the state they `fold` to                                          |
| [02-replay-from-a-file.rs](08-durability-and-audit/02-replay-from-a-file.rs)                       | a log saved as lines of JSON, read back with none of the program that wrote it           |
| [03-read-a-skip.rs](08-durability-and-audit/03-read-a-skip.rs)                                     | which steps a run left out, and because of which, read from its events                   |
| [04-survive-a-restart.rs](08-durability-and-audit/04-survive-a-restart.rs)                         | `Stores` outlive a runtime, and the next one goes on with `open`                         |
| [05-die-at-every-place.rs](08-durability-and-audit/05-die-at-every-place.rs)                       | `testing::crash`: a process dies at each write, and the run ends the same                |
| [06-rewind-a-conversation.rs](08-durability-and-audit/06-rewind-a-conversation.rs)                 | `fork`: a run made of the first events of another goes its own way                       |
| [07-who-answered-and-what-it-cost.rs](08-durability-and-audit/07-who-answered-and-what-it-cost.rs) | `answers` and `total_usage`: an audit from the events alone                              |
| [08-stores-of-your-own.rs](08-durability-and-audit/08-stores-of-your-own.rs)                       | a log of your own in `Stores`, and `testing::check_stores` for the promises it must keep |

## 09-operating

For whoever looks after the runs, and holds none of their code.

| file                                                        | the one idea                                                                  |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------- |
| [01-runs.rs](09-operating/01-runs.rs)                       | `Runs::over` the stores: start, ask and answer from another process           |
| [02-standing.rs](09-operating/02-standing.rs)               | `standing`: at which step a run is, for what it waits, and since when         |
| [03-follow.rs](09-operating/03-follow.rs)                   | `follow`: a run's events as they come, each told once                         |
| [04-before-a-deploy.rs](09-operating/04-before-a-deploy.rs) | `misfits`: the live runs that a new version could not go on with              |
| [05-two-workers.rs](09-operating/05-two-workers.rs)         | two workers of the same stores, each taking the runs of the director it holds |

## 10-under-the-hood

| file                                                                           | the one idea                                                                                       |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| [01-approval-draft.rs](10-under-the-hood/01-approval-draft.rs)                 | `DirectorFn`: `05-workflow-time-and-events/01-approval` as a function of what the run is told next |
| [02-module.rs](10-under-the-hood/02-module.rs)                                 | a module: events, inputs and an op of your own, and a state folded from them                       |
| [03-a-director-of-your-own.rs](10-under-the-hood/03-a-director-of-your-own.rs) | `Director` for a type whose runs depend on what it carries                                         |
| [04-drive-the-executor.rs](10-under-the-hood/04-drive-the-executor.rs)         | `Executor` and `Node` by hand: what a `LocalRuntime` does for you                                  |
| [05-decorate-a-port.rs](10-under-the-hood/05-decorate-a-port.rs)               | a port that wraps another: a word blanked out before the model sees it                             |
| [06-an-access-policy.rs](10-under-the-hood/06-an-access-policy.rs)             | `Access` of your own: allow a call, ask a person, or deny                                          |

## 11-a-hub-and-workers

These work for a hub, so they are given its address and a token. The tests in `conformance/ts` run them.

| file                                                                | the one idea                                                |
| ------------------------------------------------------------------- | ----------------------------------------------------------- |
| [01-worker.rs](11-a-hub-and-workers/01-worker.rs)                   | `Worker`: claims an agent's runs from a hub over HTTP       |
| [02-document-worker.rs](11-a-hub-and-workers/02-document-worker.rs) | `learns`: a worker that serves workflows as users save them |

## 12-who-a-run-is-for

| file                                                                       | the one idea                                                        |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| [01-labels-reach-a-tool.rs](12-who-a-run-is-for/01-labels-reach-a-tool.rs) | a run's `principal` and `label`s, read by a tool from its `ToolUse` |

## 13-integrity

A log that carries its own evidence.

| file                                                                          | the one idea                                                                      |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| [01-a-signed-log.rs](13-integrity/01-a-signed-log.rs)                         | `sealed_by` and `Sha256Scheme`: a log that shows an edit, checked by `verify_log` |
| [02-signed-inputs.rs](13-integrity/02-signed-inputs.rs)                       | an inbox of your own, which takes a message only when its sender signed it        |
| [03-another-integrity-scheme.rs](13-integrity/03-another-integrity-scheme.rs) | `Scheme`: a log chained in another way, here with a secret                        |

## 14-modules

`10-under-the-hood/02-module` has a module whole; these are of one part each.

| file                                                                      | the one idea                                                                  |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| [01-notes.rs](14-modules/01-notes.rs)                                     | `ModuleOf` with one event: what it adds to the log, and the state it folds to |
| [02-an-op-made-once.rs](14-modules/02-an-op-made-once.rs)                 | `idempotent_op`: a process dies as it charges, and nobody is charged twice    |
| [03-read-without-the-module.rs](14-modules/03-read-without-the-module.rs) | `read_run` of a log by one who holds none of its modules                      |

## 15-opening-up-the-agent

An `Agent` is closed: to do more, write the loop, or a director around it.

| file                                                                                       | the one idea                                                                    |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| [01-retrieve-before-each-call.rs](15-opening-up-the-agent/01-retrieve-before-each-call.rs) | `infer` in a loop of your own: a search before each request, shown to the model |
| [02-a-handoff.rs](15-opening-up-the-agent/02-a-handoff.rs)                                 | a `Director` around two agents: triage hands the customer to billing in one run |
| [03-a-budget-that-asks.rs](15-opening-up-the-agent/03-a-budget-that-asks.rs)               | `total_usage`: past a limit, a person is asked before the model is              |
| [04-a-check-before-done.rs](15-opening-up-the-agent/04-a-check-before-done.rs)             | a workflow asks a model again until its answer passes a check                   |
| [05-compaction.rs](15-opening-up-the-agent/05-compaction.rs)                               | a `Director` around an agent puts a summary in the place of old turns           |
| [06-an-agent-as-a-tool.rs](15-opening-up-the-agent/06-an-agent-as-a-tool.rs)               | a tool that starts a run by `Runs` and answers with its output                  |

## 16-large-payloads-and-erasure

| file                                                                                                     | the one idea                                                                       |
| -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| [01-a-large-input.rs](16-large-payloads-and-erasure/01-a-large-input.rs)                                 | a document leaves the log for a blob by itself, and is erased by name              |
| [02-erase-a-signed-log.rs](16-large-payloads-and-erasure/02-erase-a-signed-log.rs)                       | `sealed_by` and `spill_over`: the content goes, and the log still verifies         |
| [03-a-log-moved-without-its-blobs.rs](16-large-payloads-and-erasure/03-a-log-moved-without-its-blobs.rs) | a run whose values are missing is refused as `blobs-absent`, and goes on with them |
| [04-erase-one-message.rs](16-large-payloads-and-erasure/04-erase-one-message.rs)                         | `turn.compacted`, then `Removal::named`: one message goes, the talk goes on        |
| [05-an-image-through-a-run.rs](16-large-payloads-and-erasure/05-an-image-through-a-run.rs)               | bytes put beside a run, named in its input, and read by a range                    |

## 17-two-parties

| file                                                          | the one idea                                                                           |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| [01-a-party-request.rs](17-two-parties/01-a-party-request.rs) | `sigs`: a request and an answer signed by a stranger, checked at a door and in the log |

## 18-children-by-name

A child is started by its name. A `Flow` starts those its `Workflow` holds, and
a document also one that another process holds.

| file                                                                                                   | the one idea                                                                           |
| ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| [01-a-child-in-a-pool.rs](18-children-by-name/01-a-child-in-a-pool.rs)                                 | `director_elsewhere` and `pool`: another runtime of the same stores runs the child     |
| [02-a-pool-chosen-at-run-time.rs](18-children-by-name/02-a-pool-chosen-at-run-time.rs)                 | a pool read from the input is asked of `Access`: allowed, asked of a person, or denied |
| [03-a-start-deadline.rs](18-children-by-name/03-a-start-deadline.rs)                                   | `schedule_to_start` fails a child that nobody takes in time                            |
| [04-a-child-reopened-on-earlier-turns.rs](18-children-by-name/04-a-child-reopened-on-earlier-turns.rs) | an agent opens on `content` and an earlier `conversation`, at the cost of copying it   |

## 19-programs

Larger ones, each a program of several ideas.

| file                                                         | the one idea                                                                       |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| [01-chat.rs](19-programs/01-chat.rs)                         | a conversation with a shop's agent, and a refund once a person approved it         |
| [02-host.rs](19-programs/02-host.rs)                         | a service that embeds a runtime, with a run per customer                           |
| [03-order-saga.rs](19-programs/03-order-saga.rs)             | seven steps with retries and deadlines, undone in reverse when one fails for good  |
| [04-planner.rs](19-programs/04-planner.rs)                   | a model plans, agents write at once, a second model reviews, a person publishes    |
| [05-document-order.rs](19-programs/05-document-order.rs)     | an order as a document, with a module that takes the payment                       |
| [06-document-built.rs](19-programs/06-document-built.rs)     | an order as a document that Rust makes, drawn and run                              |
| [07-document-service.rs](19-programs/07-document-service.rs) | users store workflows: what is wrong, what is missing, and a revision for each run |
| [08-an-order.rs](19-programs/08-an-order.rs)                 | an order drafted, looked at, charged, paid within a day and told by each channel   |
