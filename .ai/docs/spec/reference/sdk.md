# Reference: sdk

Generated from the rule records. Do not edit. Protocol 0.47.0.

`@corbits-experimental/core-sdk`. These are facts of this TypeScript implementation; no other implementation is bound by them.

## Contents

- [abi](#abi)
- [sdk](#sdk)

## abi

<a id="abi.trap.corbits-fn"></a>
**abi.trap.corbits-fn** · MUST · unchecked — `corbits-fn` writes a panic's message there.

## sdk

<a id="sdk.package.imports"></a>
**sdk.package.imports** · MUST · ts — The SDK imports `@corbits-experimental/core-protocol` and nothing else from the workspace.

<a id="sdk.package.no-ports"></a>
**sdk.package.no-ports** · MUST · unchecked — The SDK never touches a port and never runs anything; the executor runs what it produces, and `@corbits-experimental/core-local` runs it in one process.

<a id="sdk.agent.smallest"></a>
**sdk.agent.smallest** · MUST · rows — The smallest agent is `defineAgent({ id, systemPrompt })`.

Example `agent/define.jsonl#the-smallest-agent`:

```json
{
  "given": { "agent": { "id": "editor", "systemPrompt": "Be brief." } },
  "answer": { "defined": "editor" }
}
```

<a id="sdk.agent.spec"></a>
**sdk.agent.spec** · MUST · ts — Every other field of `AgentSpec` has a default:

<a id="sdk.agent.seams"></a>
**sdk.agent.seams** · MUST · ts — A function-valued `systemPrompt`, `source` or `inference`, `conversation: { until }`, `compactor`, `modules`, `config`, `gateTimeoutMs`, `before`, `after` and `show` are the agent's seams, each optional.

<a id="sdk.agent.source"></a>
**sdk.agent.source** · MUST · rows — `source.sourceId` names which configured inference adapter answers ([port.inference.source](../roles/inference.md#port.inference.source)) and `source.model` the model, the adapter's default when left out.

<a id="sdk.agent.inference-options"></a>
**sdk.agent.inference-options** · MUST · rows — `inference` (`maxTokens`, `temperature`, `thinking`, `effort`), or what a function-valued `inference` answers ([sdk.agent.seam.inference.asked](#sdk.agent.seam.inference.asked)), goes with every request, the compaction summary's too, beside the system prompt.

<a id="sdk.agent.seam.inference.asked"></a>
**sdk.agent.seam.inference.asked** · MUST · rows — A function-valued `inference` is asked with the context on every request that sends options, a retry's and a summary's included. Its answer is the whole of the options sent beside the system prompt, never merged over another value.

Why: so options can follow the run (a lower effort for routine rounds) without a second, static field to reason about.

<a id="sdk.agent.system-prompt"></a>
**sdk.agent.system-prompt** · MUST · rows — The request's `options` carry the system prompt beside the `inference` options (`InferenceOptions.systemPrompt`).

Why: so a request read from the log shows it there.

<a id="sdk.agent.retry-policy"></a>
**sdk.agent.retry-policy** · MUST · rows — `RetryPolicy = { attempts: number; backoffMs: number }`, with `attempts` counting the first, is shared with workflow steps.

<a id="sdk.agent.hash"></a>
**sdk.agent.hash** · MUST · ts — The director's hash, as every SDK director's, is `sha256-` and the lowercase hex SHA-256 of its definition's canonical JSON, computed synchronously in the SDK.

Why: so no other definition can be made to share it.

<a id="sdk.agent.hash.defaults"></a>
**sdk.agent.hash.defaults** · MUST · rows — The director's hash covers the spec with its defaults filled in, so a default spelled out hashes as one left out.

<a id="sdk.agent.define.throws"></a>
**sdk.agent.define.throws** · MUST · rows — `defineAgent` throws, naming the field, on:

| field                                                            | what throws                                                                                                                                                                                           |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                                             | an `id` that is not a name ([run.director-ref](../common/run.md#run.director-ref); `agent:<id>` is the access request's `agent`, [sdk.agent.authorization.request](#sdk.agent.authorization.request)) |
| `maxTurns`, `retry.attempts`, `compactAtTokens`, `gateTimeoutMs` | one that is not a positive integer                                                                                                                                                                    |
| `retry.backoffMs`                                                | a negative `retry.backoffMs`                                                                                                                                                                          |
| `compactor.keep`                                                 | a `compactor.keep` that is not 0 or a positive integer                                                                                                                                                |
| `tools`                                                          | two tools of one name                                                                                                                                                                                 |
| `modules`                                                        | two modules of one name                                                                                                                                                                               |
| `isolation`                                                      | `isolation` without `tools`                                                                                                                                                                           |
| `isolation.credentials`                                          | an empty credential name, and a credential handle that is not a protocol id                                                                                                                           |

Example `agent/define.jsonl#an-empty-id`:

```json
{
  "given": { "agent": { "id": "", "systemPrompt": "Be brief." } },
  "answer": { "refused": { "code": "id-empty" } }
}
```

<a id="sdk.agent.tools.value"></a>
**sdk.agent.tools.value** · MAY · unchecked — `tools` are what the model is offered and all it may call ([director.tools.lists](../roles/director.md#director.tools.lists)); a tool may be a whole tool value (a definition with its handler, as the adapter kit makes one; [director.tools.carry-more](../roles/director.md#director.tools.carry-more)).

<a id="sdk.agent.tools.definition-alone"></a>
**sdk.agent.tools.definition-alone** · MUST · rows — The agent keeps only `name`, `description` and `inputSchema` of a tool, so the hash and every request hold the definition alone ([director.tools.definition-alone](../roles/director.md#director.tools.definition-alone)).

<a id="sdk.agent.tools.as-given"></a>
**sdk.agent.tools.as-given** · MUST · rows — The director offers the tool values as given (`Director.tools`, [director.tools.lists](../roles/director.md#director.tools.lists)).

Why: so a node in the same process runs each by its handler with nothing passed again ([director.tools.in-process](../roles/node.md#director.tools.in-process)).

<a id="sdk.agent.tools.listed"></a>
**sdk.agent.tools.listed** · MUST · rows — Left out, `tools` are whatever the tools port offers: when the run starts the agent issues `tools.list` and, on its outcome, the request with the listed tools.

Why: so a tools adapter's own definitions (tools-posix's, an MCP server's) need no copy in the spec.

<a id="sdk.agent.tools.view"></a>
**sdk.agent.tools.view** · MUST · rows — Every later request offers, and every call is checked against, the listing the state's `tools` view holds ([view.tools](../common/view.md#view.tools)).

<a id="sdk.agent.tools.lists-once"></a>
**sdk.agent.tools.lists-once** · MUST · rows — The agent lists again only while the state's `tools` view is `null`.

<a id="sdk.agent.tools.list-failed"></a>
**sdk.agent.tools.list-failed** · MUST · rows — A listing that fails fails the run (`agent <id> could not list its tools: <why>`).

<a id="sdk.agent.tools.no-port"></a>
**sdk.agent.tools.no-port** · MUST · unchecked — A node with no tools port lists none ([exec.dispatch.tools-list](../roles/executor.md#exec.dispatch.tools-list)), so an agent that names no tools runs there with none.

<a id="sdk.agent.decide"></a>
**sdk.agent.decide** · MUST · unchecked — `defineAgent` returns a `Director` whose `decide` is a pure function over `RunState` ([director.decide.pure](../roles/director.md#director.decide.pure)).

<a id="sdk.agent.started"></a>
**sdk.agent.started** · MUST · rows — On `started` the agent seeds the conversation, then issues `inference.complete` (with no `tools`, `tools.list` first, [sdk.agent.tools.listed](#sdk.agent.tools.listed)).

<a id="sdk.agent.started.by-length"></a>
**sdk.agent.started.by-length** · MUST · rows — The `inference.complete` names the run's conversation by its length rather than repeating it ([port.inference.sent](../roles/executor.md#port.inference.sent)).

<a id="sdk.agent.trigger.conversation"></a>
**sdk.agent.trigger.conversation** · MUST · rows — A trigger payload `{ content?: Shown; conversation?: Turn[] }` (`Shown` text or a list of text and media blocks) appends each `conversation` turn as it is, then `content` as a user turn.

<a id="sdk.agent.trigger.child"></a>
**sdk.agent.trigger.child** · MUST · rows — A child run opens from its parent's input as a root run opens from its trigger payload ([sdk.agent.trigger.conversation](#sdk.agent.trigger.conversation), [sdk.agent.trigger.other](#sdk.agent.trigger.other), [sdk.agent.trigger.invalid](#sdk.agent.trigger.invalid)). A child input that fails [sdk.agent.trigger.invalid](#sdk.agent.trigger.invalid) fails the run with its message prefixed `input:`.

Why: so a parent re-opens a child on earlier turns as a caller re-opens a root run. A model's `asTool` arguments are held to `Spawn.input` only under a declared shape: to keep a model from writing `conversation`, declare a strict one.

<a id="sdk.agent.trigger.other"></a>
**sdk.agent.trigger.other** · MUST · rows — A string, or a non-empty list of text and media blocks, is one user turn of it, so media stays media; any other payload is one user turn of `JSON.stringify(payload)`.

<a id="sdk.agent.trigger.invalid"></a>
**sdk.agent.trigger.invalid** · MUST · rows — A payload with `content` or `conversation` is that shape alone: another key beside them, a `content` that is not `Shown`, or a `conversation` that is not a list of `Turn`s fails the run with `code: "invalid-trigger"`.

Why: so a domain object never loses fields by a key's name (send it under another key).

<a id="sdk.agent.trigger.unpaired"></a>
**sdk.agent.trigger.unpaired** · MUST · rows — A `conversation` holding a `tool_call` no later turn answers with its `tool_result`, or a `tool_result` that follows no call of it, fails the run with `code: "invalid-trigger"`.

Why: a carried call is never taken for one the run made, which it would dispatch and send to the model without its result.

<a id="sdk.agent.reply.recorded"></a>
**sdk.agent.reply.recorded** · MUST · rows — On an ok `outcome.inference.complete` the agent appends `turn.appended` (assistant) and `usage.recorded` with the source that served the request (the output's `served`, or else the source it was issued with).

<a id="sdk.agent.reply.unknown-tool"></a>
**sdk.agent.reply.unknown-tool** · MUST · rows — If the turn has tool-use blocks, the agent answers each call to a tool the request did not offer with an error tool result `unknown tool <name>`, issuing nothing for it.

<a id="sdk.agent.reply.access"></a>
**sdk.agent.reply.access** · MUST · rows — If the turn has tool-use blocks, the agent issues `access.decide` per other call (with `isolation`, once its sidecar is ready, [sdk.agent.isolation.sidecar](#sdk.agent.isolation.sidecar)).

<a id="sdk.agent.reply.completes"></a>
**sdk.agent.reply.completes** · MUST · rows — A turn without tool-use blocks, with `conversation` `"single"` (the default), is a `complete` with the reply's text (`textOf`, [readers.text-of](../common/readers.md#readers.text-of)) as `output.ref`, unless `after` holds it ([sdk.agent.seam.after.stands](#sdk.agent.seam.after.stands)).

Why: so an agent's output is always a string ([readers.agent-output](../common/readers.md#readers.agent-output)).

<a id="sdk.agent.reply.open"></a>
**sdk.agent.reply.open** · MUST · rows — A turn without tool-use blocks, with `conversation` `"open"`, waits for the next `input.message` (with `{ until }`, unless `until` holds: [sdk.agent.seam.until.asked](#sdk.agent.seam.until.asked)), unless `after` holds it ([sdk.agent.seam.after.stands](#sdk.agent.seam.after.stands)).

<a id="sdk.agent.reply.superseded"></a>
**sdk.agent.reply.superseded** · MUST · rows — A reply without tool calls that a user turn appended after its request has not seen is superseded: only its `usage.recorded` is appended and the inference is issued again.

Why: so the conversation never answers out of order.

<a id="sdk.agent.on-access.allow"></a>
**sdk.agent.on-access.allow** · MUST · rows — On `outcome.access.decide` allow the agent issues `tools.run` (with `isolation`, `isolation.call`).

<a id="sdk.agent.on-access.deny"></a>
**sdk.agent.on-access.deny** · MUST · rows — On `outcome.access.decide` deny the agent appends a tool-result turn with the refusal (`Permission denied: <name> is not allowed`, then `: <reason>` when access gave one).

<a id="sdk.agent.on-access.ask"></a>
**sdk.agent.on-access.ask** · MUST · rows — On `outcome.access.decide` ask the agent appends `gate.opened` (approval, with access's `reason` and `request` when given) and nothing else, which is a wait.

<a id="sdk.agent.gate-timeout"></a>
**sdk.agent.gate-timeout** · MUST · rows — With `gateTimeoutMs`, the gate also carries `expiresAt` and a `timer.set` due then.

<a id="sdk.agent.gate-timeout.answered"></a>
**sdk.agent.gate-timeout.answered** · MUST · ts — The `gateTimeoutMs` timer is cleared when the gate is answered.

<a id="sdk.agent.gate-timeout.pending"></a>
**sdk.agent.gate-timeout.pending** · MUST · rows — The same `gateTimeoutMs` deadline holds for a pending call's `answer` gate ([sdk.person.answer.opens](../roles/sdk.md#sdk.person.answer.opens)).

<a id="sdk.agent.result.turn"></a>
**sdk.agent.result.turn** · MUST · rows — On `outcome.tools.run` or `outcome.isolation.call` the agent appends the tool-result turn, whose `tool_result` block holds the result's content as blocks (a string, or a structured value as its JSON, becomes one text block).

<a id="sdk.agent.result.all-answered"></a>
**sdk.agent.result.all-answered** · MUST · rows — When every call of the assistant turn has a result, the agent issues `inference.complete`.

<a id="sdk.agent.answer"></a>
**sdk.agent.answer** · MUST · rows — On `input.answer` for an open gate the agent appends `gate.cleared` and continues the parked call.

<a id="sdk.agent.input.shown"></a>
**sdk.agent.input.shown** · MUST · rows — An `input.message`, `input.signal` or a carried module's input is shown to the model as `show` says ([sdk.agent.seam.show.asked](#sdk.agent.seam.show.asked)), by default only a message.

<a id="sdk.agent.input.turn"></a>
**sdk.agent.input.turn** · MUST · rows — Shown, the input is appended as a user turn and the agent issues `inference.complete` unless something is still in motion (a call in flight, an open gate, a timer not yet fired, an unanswered tool call).

<a id="sdk.agent.input.busy"></a>
**sdk.agent.input.busy** · MUST · rows — An input shown while something is still in motion is answered by that cycle.

<a id="sdk.agent.cancel"></a>
**sdk.agent.cancel** · MUST · rows — On `input.cancel` the agent returns `[]` ([input.cancel.decided-once](../roles/executor.md#input.cancel.decided-once), [input.cancel.appends](../roles/director.md#input.cancel.appends), [input.cancel.batch](../roles/executor.md#input.cancel.batch)).

<a id="sdk.agent.compaction.summary"></a>
**sdk.agent.compaction.summary** · MUST · rows — On `outcome.inference.complete` with a context-overflow `Failure` the agent issues `inference.complete` for a summary over the conversation with a compaction system prompt.

<a id="sdk.agent.compaction.applied"></a>
**sdk.agent.compaction.applied** · MUST · rows — On the summary's outcome the agent appends `turn.compacted` and the summary's `usage.recorded` (compactor `"summary"`, or the `compactor`'s name), and re-issues the original inference.

<a id="sdk.agent.compaction.summary-turn"></a>
**sdk.agent.compaction.summary-turn** · MUST · rows — The summary is a user turn that begins `Summary of the conversation so far:` and a new line.

<a id="sdk.agent.compaction.scripted"></a>
**sdk.agent.compaction.scripted** · MUST · unchecked — The summary request takes the next reply a scripted model has, like any request.

<a id="sdk.agent.compaction.threshold"></a>
**sdk.agent.compaction.threshold** · MUST · rows — With `compactAtTokens`, a reply whose input and output tokens reach it compacts the same way before the next inference; the reply's `input` counts uncached input only, so a long prompt served from the cache counts little toward it.

<a id="sdk.agent.compaction.failed"></a>
**sdk.agent.compaction.failed** · MUST · rows — A summary's failure fails the run, and says compaction failed.

<a id="sdk.agent.compaction.overflow-again"></a>
**sdk.agent.compaction.overflow-again** · MUST · rows — A context overflow with no assistant turn since the last compaction (of the request that compaction re-issued, or of its retry) fails the run with that `Failure`, whichever compactor made it and whatever asked for it.

Why: compacting again would only summarize a summary, and the next request would overflow as the last did.

<a id="sdk.agent.compaction.usage"></a>
**sdk.agent.compaction.usage** · MUST · rows — A summary's tokens count toward the run's usage (`usage.bySource`) like any reply's.

<a id="sdk.agent.retry.timer"></a>
**sdk.agent.retry.timer** · MUST · rows — On `outcome.inference.complete` with a retryable `Failure`, or one coded `interrupted` ([failure.interrupted.sdk](../roles/sdk.md#failure.interrupted.sdk)), within `retry.attempts`, the agent appends `timer.set { timerId, at }`.

Why: an inference has no effect beyond its cost.

<a id="sdk.agent.retry.at"></a>
**sdk.agent.retry.at** · MUST · rows — The retry timer's `at` is the cause's time plus `retry.backoffMs` doubled for each failure before it, or the failure's `retryAfterMs` when that is longer, and never more than a day out.

<a id="sdk.agent.retry.fires"></a>
**sdk.agent.retry.fires** · MUST · rows — The node fires the retry timer and the `input.timer` re-issues the inference.

<a id="sdk.agent.retry.other"></a>
**sdk.agent.retry.other** · MUST · rows — Any other inference failure fails the run with the provider's own `Failure`.

<a id="sdk.agent.retry.last"></a>
**sdk.agent.retry.last** · MUST · rows — The last attempt's `Failure` keeps its code, says `inference failed after <n> attempts: <message>` and is `retryable: false`.

Why: nothing will try again.

<a id="sdk.agent.retry.count"></a>
**sdk.agent.retry.count** · MUST · rows — The attempt count is `usage.attempts`, the failed inferences since the last one that answered ([view.usage.counts](../common/view.md#view.usage.counts)), so it lives in the log.

<a id="sdk.agent.recovery.tool"></a>
**sdk.agent.recovery.tool** · MUST · rows — An interrupted `tools.run` ([director.recovery.outcome](../roles/executor.md#director.recovery.outcome)) becomes an error tool result.

<a id="sdk.agent.budget"></a>
**sdk.agent.budget** · MAY · unchecked — A cap on what a run spends is a `before` that reads `totalUsage(ctx.state)` and returns `{ fail }` or `{ ask }` once it is reached (`14-opening-up-the-agent/04-a-budget-that-asks`).

<a id="sdk.agent.failure.max-turns"></a>
**sdk.agent.failure.max-turns** · MUST · rows — A run that fails names what to change: `max-turns` names the agent and its `maxTurns` (`agent <id> asked for a tool and reached maxTurns (<n>) turns in one cycle; raise maxTurns if the task needs more`).

<a id="sdk.agent.failure.trigger"></a>
**sdk.agent.failure.trigger** · MUST · rows — A trigger whose `conversation` is not a list of `Turn`s names the turn and field.

<a id="sdk.agent.max-turns.counts"></a>
**sdk.agent.max-turns.counts** · MUST · rows — `maxTurns` counts `usage.cycleTurns` ([view.usage.cycle](../common/view.md#view.usage.cycle)): the turns of one cycle, tool rounds and replies `after` sends back alike. A message joining a cycle under way continues it; a superseded reply (never appended) and compaction change nothing.

Why: a long conversation is many short cycles, not one, and a run re-opened on a conversation that ended in a tool loop starts its own budget. Bound an `open` agent's life in `before` on `usage.assistantTurns` or token usage.

<a id="sdk.agent.ids"></a>
**sdk.agent.ids** · MUST · rows — Ids are unique by the head they were minted at. A summary's names its range and reason (`summary-<head>-<toSeq>-<reason>`); the request a compaction re-issues, the `tools.list` it waits on, its retry timer and their retries end `-compacted`.

<a id="sdk.agent.show.default"></a>
**sdk.agent.show.default** · MUST · ts — By default a message is shown as `From:` and `Subject:` lines when it has them, a blank line, its `content` (or its `payload` as JSON), and `Attachments:` naming each attachment and its media type.

<a id="sdk.agent.show.media"></a>
**sdk.agent.show.media** · MUST · rows — An image (`image/*`) or PDF attachment follows as an `image` or `document` block of the same blob, so the turn is those blocks after the text, and the inference adapter reads the bytes when it calls the model.

<a id="sdk.agent.show.plain"></a>
**sdk.agent.show.plain** · MUST · rows — A message with none of these is its text alone.

Example `agent/show.jsonl#content-alone`:

```json
{ "given": { "message": { "content": "Hi." } }, "answer": "Hi." }
```

<a id="sdk.agent.seam.context"></a>
**sdk.agent.seam.context** · MUST · ts — Every function is given an `AgentContext<C> = { state, cause, runId, config }` (the run's state, the cause being decided on, its run id and the spec's `config`); `before` and `after` are given `SeamContext<C> = AgentContext<C> & { answer? }`.

<a id="sdk.agent.seam.pure"></a>
**sdk.agent.seam.pure** · MUST · unchecked — Every function runs inside `decide`, so it must be pure.

<a id="sdk.agent.seam.source-hashed"></a>
**sdk.agent.seam.source-hashed** · MUST · ts — Functions are hashed by their source text, so a constant one closes over is not: put it in `config`.

<a id="sdk.agent.seam.config-hashed"></a>
**sdk.agent.seam.config-hashed** · MUST · ts — `config` is hashed.

<a id="sdk.agent.seam.before.returns"></a>
**sdk.agent.seam.before.returns** · MUST · rows — `before(ctx)` returns `Before = { record?, show?, call?, ask?, fail?, compact? }`, or undefined to let the request go.

<a id="sdk.agent.seam.before.record"></a>
**sdk.agent.seam.before.record** · MUST · ts — `record` (module events, `events.x.append`) is appended.

<a id="sdk.agent.seam.before.show"></a>
**sdk.agent.seam.before.show** · MUST · ts — `show` (text or blocks) is a user turn.

<a id="sdk.agent.seam.before.call"></a>
**sdk.agent.seam.before.call** · MUST · ts — After `record` and `show`, `call` (a carried module's `ops.x.issue(...)`) issues that op, and the request waits.

<a id="sdk.agent.seam.before.ask"></a>
**sdk.agent.seam.before.ask** · MUST · rows — After `record` and `show`, `ask` (any JSON, the person's `request`) opens an `answer` gate holding neither a call nor a step, and the request waits.

<a id="sdk.agent.seam.before.again"></a>
**sdk.agent.seam.before.again** · MUST · ts — `before` is asked again on the op's outcome (`ctx.cause`) or the gate's answer (`ctx.answer`), and decides afresh.

<a id="sdk.agent.seam.before.fail"></a>
**sdk.agent.seam.before.fail** · MUST · rows — `fail` (a `Failure`) fails the run.

<a id="sdk.agent.seam.before.hold-ids"></a>
**sdk.agent.seam.before.hold-ids** · MUST · rows — The SDK mints the hold's ids (`before-<head>`); nothing reads them but the agent.

<a id="sdk.agent.seam.before.hold-message"></a>
**sdk.agent.seam.before.hold-message** · MUST · ts — A message that arrives during a hold joins the conversation the held request sends.

<a id="sdk.agent.seam.before.new-only"></a>
**sdk.agent.seam.before.new-only** · MUST · rows — `before` is asked before each new request only: not before a retry (`retry`) or a summary (`compactor`), which re-ask what was asked.

<a id="sdk.agent.seam.before.compact"></a>
**sdk.agent.seam.before.compact** · MUST · rows — When nothing holds the request, `compact` (a reason) compacts the conversation with the agent's `compactor` as the threshold does, the reason on `turn.compacted`, then issues the request. A `show` beside it is appended before the range is chosen.

<a id="sdk.agent.seam.before.compact.model"></a>
**sdk.agent.seam.before.compact.model** · MUST · rows — With a model compactor, the summary `compact` asks for is requested first, and the request follows the summary's outcome without asking `before` again.

Why: `before` has answered for this request; asking it again on the summary's outcome could ask for a second compaction.

<a id="sdk.agent.seam.before.compact.held"></a>
**sdk.agent.seam.before.compact.held** · MUST · rows — Beside `call`, `ask` or `fail`, `compact` is not read: the request is held and nothing is compacted.

<a id="sdk.agent.seam.before.compact.reason"></a>
**sdk.agent.seam.before.compact.reason** · MUST · rows — The reason is one name segment (`^[a-z0-9-]+$`, at most 64 characters) other than `threshold` and `context-overflow`, which the agent reserves; any other fails the run with `code: "invalid-compact-reason"`, the message naming `before`.

Why: a summary's intent id carries the reason ([sdk.agent.ids](#sdk.agent.ids)).

<a id="sdk.agent.seam.before.compact.none"></a>
**sdk.agent.seam.before.compact.none** · MUST · rows — When nothing can be compacted, the request goes out unchanged.

<a id="sdk.agent.seam.before.compact.once"></a>
**sdk.agent.seam.before.compact.once** · MUST · rows — When `before` asks for a compaction, `compactAtTokens` is not consulted for that request: at most one compaction per request.

<a id="sdk.agent.seam.after.asked"></a>
**sdk.agent.seam.after.asked** · MUST · rows — `after(ctx)` is asked when a reply that asks for no tool has joined the conversation, before the run completes (`single`) or waits (`open`); `ctx.state` holds the reply as its last assistant turn.

<a id="sdk.agent.seam.after.returns"></a>
**sdk.agent.seam.after.returns** · MUST · rows — `after(ctx)` returns `After = { record?, show?, call?, ask?, fail? }`, or undefined to let the reply stand.

<a id="sdk.agent.seam.after.record"></a>
**sdk.agent.seam.after.record** · MUST · rows — `record` (module events, `events.x.append`) is appended, and alone lets the reply stand.

<a id="sdk.agent.seam.after.show"></a>
**sdk.agent.seam.after.show** · MUST · rows — `show` (text or blocks) is a user turn after the reply, so the model is asked again ([sdk.agent.seam.after.stands](#sdk.agent.seam.after.stands)).

<a id="sdk.agent.seam.after.call"></a>
**sdk.agent.seam.after.call** · MUST · rows — After `record` and `show`, `call` (a carried module's `ops.x.issue(...)`) issues that op, and the reply waits: the run neither completes nor rests.

<a id="sdk.agent.seam.after.ask"></a>
**sdk.agent.seam.after.ask** · MUST · rows — After `record` and `show`, `ask` (any JSON, the person's `request`) opens an `answer` gate holding neither a call nor a step, and the reply waits.

<a id="sdk.agent.seam.after.again"></a>
**sdk.agent.seam.after.again** · MUST · rows — `after` is asked again on the op's outcome (`ctx.cause`) or the gate's answer (`ctx.answer`), and decides afresh.

<a id="sdk.agent.seam.after.fail"></a>
**sdk.agent.seam.after.fail** · MUST · rows — `fail` (a `Failure`) fails the run.

<a id="sdk.agent.seam.after.stands"></a>
**sdk.agent.seam.after.stands** · MUST · rows — Once nothing holds it, a reply stands only while it is the conversation's last turn: a `single` agent completes and an open one waits. A later user turn asks the model again, through `before` and compaction but not `after`.

Why: so a reply is never the last word over something the model has not read.

<a id="sdk.agent.seam.after.hold-ids"></a>
**sdk.agent.seam.after.hold-ids** · MUST · rows — The SDK mints the hold's ids (`after-<head>`); nothing reads them but the agent.

<a id="sdk.agent.seam.after.replies-only"></a>
**sdk.agent.seam.after.replies-only** · MUST · rows — `after` is not asked for a reply with tool calls, a superseded reply ([sdk.agent.reply.superseded](#sdk.agent.reply.superseded)), a summary's reply, a failed inference or a retry.

<a id="sdk.agent.seam.after.max-turns"></a>
**sdk.agent.seam.after.max-turns** · MUST · rows — A re-ask once `usage.cycleTurns` has reached `maxTurns` ([sdk.agent.max-turns.counts](#sdk.agent.max-turns.counts)) fails the run with `code: "max-turns"` and the message `agent <id> held its reply and reached maxTurns (<n>) turns in one cycle; raise maxTurns if the task needs more`.

Why: without it a seam that always shows asks for ever. A message that came while the reply rested began a new cycle, so the seam's turns never refuse a person's message.

<a id="sdk.agent.seam.after.hold-message"></a>
**sdk.agent.seam.after.hold-message** · MUST · rows — A message that arrives during a hold joins the conversation; at the hold's end it asks the model again as any message does. Arriving while the reply was the last turn, it began a new cycle ([view.usage.cycle](../common/view.md#view.usage.cycle)).

<a id="sdk.agent.seam.after.order"></a>
**sdk.agent.seam.after.order** · MUST · rows — `after` is asked first; `until` ([sdk.agent.seam.until.asked](#sdk.agent.seam.until.asked)) only once the reply stands.

<a id="sdk.agent.seam.show.asked"></a>
**sdk.agent.seam.show.asked** · MUST · rows — `show(ctx)` is asked for every `input.message`, `input.signal` and carried module input.

<a id="sdk.agent.seam.show.shown"></a>
**sdk.agent.seam.show.shown** · MUST · rows — Text or blocks `show(ctx)` returns are shown.

<a id="sdk.agent.seam.show.hidden"></a>
**sdk.agent.seam.show.hidden** · MUST · rows — `show(ctx)` returning `false` shows nothing.

<a id="sdk.agent.seam.show.default"></a>
**sdk.agent.seam.show.default** · MUST · rows — `show(ctx)` returning undefined shows the default (a message as [sdk.agent.show.default](#sdk.agent.show.default), anything else nothing).

<a id="sdk.agent.seam.until.asked"></a>
**sdk.agent.seam.until.asked** · MUST · rows — `conversation: { until }` is an open conversation whose `until(ctx)` is asked whenever the agent would wait (nothing in flight, no gate, no timer, no open call).

<a id="sdk.agent.seam.until.completes"></a>
**sdk.agent.seam.until.completes** · MUST · rows — Once `until(ctx)` holds the run completes with the last reply's text.

<a id="sdk.agent.seam.compactor.replaces"></a>
**sdk.agent.seam.compactor.replaces** · MUST · ts — `compactor` replaces the default summary when the agent compacts (overflow or `compactAtTokens`).

<a id="sdk.agent.seam.compactor.range"></a>
**sdk.agent.seam.compactor.range** · MUST · rows — The SDK chooses the range compacted: a prefix of the conversation, leaving the latest plain user message and the last `keep` turns (default 0), never parting a tool result from its call nor an earlier summary's turns.

<a id="sdk.agent.seam.compactor.model"></a>
**sdk.agent.seam.compactor.model** · MUST · rows — With `prompt` and `source` (`prompt` defaulting to the SDK's summary prompt, `source` to the agent's) the model summarizes as by default.

<a id="sdk.agent.seam.compactor.pure"></a>
**sdk.agent.seam.compactor.pure** · MUST · rows — With `summarize(turns)` the summary is that function's answer, appended at once, and no model is asked: its text as one user turn, or its turns as given, each with its own role, content and `at` (none drops the range).

<a id="sdk.agent.seam.compactor.turns.paired"></a>
**sdk.agent.seam.compactor.turns.paired** · MUST · rows — Among the turns a pure compactor returns, each `tool_call` needs its `tool_result` (by `callId`) in a later returned turn and each `tool_result` a call in an earlier one, or the run fails with `code: "compactor-unpaired"`, naming the compactor.

Why: a provider refuses a call sent without its result and a result without its call; the kept turns never begin on a result ([sdk.agent.seam.compactor.range](#sdk.agent.seam.compactor.range)).

<a id="sdk.agent.seam.compactor.name"></a>
**sdk.agent.seam.compactor.name** · MUST · ts — The `compactor`'s `name` is recorded on `turn.compacted`.

<a id="sdk.agent.isolation.sidecar"></a>
**sdk.agent.isolation.sidecar** · MUST · rows — With `isolation`, every tool call runs inside a sidecar ([sidecar.director.flow](../roles/director.md#sidecar.director.flow)) that holds the credentials the agent names, each delivered under its key, the name its tools read it by.

<a id="sdk.agent.isolation.declares-tools"></a>
**sdk.agent.isolation.declares-tools** · MUST · ts — An isolated agent declares its `tools`.

Why: the isolation port has no op that lists a sidecar's tools.

<a id="sdk.agent.isolation.handler-in-sidecar"></a>
**sdk.agent.isolation.handler-in-sidecar** · MUST · unchecked — The handler never runs in the node: the agent offers the definition, and the sidecar runs the call (the spec's `command` is the sidecar itself, [sidecar.command](../common/sidecar.md#sidecar.command)).

<a id="sdk.agent.isolation.run-sidecar"></a>
**sdk.agent.isolation.run-sidecar** · MUST · unchecked — The kit's `runSidecar` (`@corbits-experimental/core-adapter-kit`) is all of one sidecar: tools that read what was delivered by name.

<a id="sdk.agent.isolation.tool"></a>
**sdk.agent.isolation.tool** · MUST · unchecked — A `Tool` is a `ToolDefinition` with its handler.

<a id="sdk.agent.isolation.tool-file"></a>
**sdk.agent.isolation.tool-file** · MAY · unchecked — The file that defines the tool for the agent's `tools` can run the sidecar when it is the entry, and the definition is written once (`examples/08-swapping-adapters/06-secrets-in-a-sandbox.sidecar.ts` is one).

<a id="sdk.agent.isolation.start-first"></a>
**sdk.agent.isolation.start-first** · MUST · rows — The first reply with tool calls issues `isolation.start` with `spec`, before any call is authorized.

<a id="sdk.agent.isolation.view"></a>
**sdk.agent.isolation.view** · MUST · unchecked — Everything the agent knows of its sidecars it reads from the run's `isolation` view ([view.isolation.shape](../common/view.md#view.isolation.shape)): the live one, its `publicKey`, and what it holds by name.

<a id="sdk.agent.isolation.deliver"></a>
**sdk.agent.isolation.deliver** · MUST · rows — Once a sidecar has started, for each credential in name order: `secrets.resolve` (`agent` `agent:<id>`), `secrets.seal` for the sidecar's `publicKey`, and `isolation.deliver` with the seal's `envelopeHash` and the credential's name.

<a id="sdk.agent.isolation.calls"></a>
**sdk.agent.isolation.calls** · MUST · rows — Once the live sidecar holds every credential, the waiting calls go to `access.decide` and each allowed call is `isolation.call` on that sidecar, decided on as `tools.run` is.

<a id="sdk.agent.isolation.envelope-lost"></a>
**sdk.agent.isolation.envelope-lost** · MUST · rows — On `envelope-lost` on a delivery (the process that sealed it is gone, as after a crash between seal and deliver) the agent resolves and seals that credential again.

<a id="sdk.agent.isolation.lost.call"></a>
**sdk.agent.isolation.lost.call** · MUST · rows — A call lost with its sidecar (`sidecar-lost`, or `not-found`, an adapter that no longer knows it, which mark the sidecar lost in the view, [view.isolation.lost](../common/view.md#view.isolation.lost)) is answered as an error.

<a id="sdk.agent.isolation.lost.another"></a>
**sdk.agent.isolation.lost.another** · MUST · rows — After a sidecar is lost the next call that needs a sidecar starts another, which gets every credential again.

<a id="sdk.agent.isolation.start-interrupted"></a>
**sdk.agent.isolation.start-interrupted** · MUST · rows — An interrupted start is started again.

<a id="sdk.agent.isolation.allowed-waits"></a>
**sdk.agent.isolation.allowed-waits** · MUST · rows — A call allowed while no sidecar is ready waits and is authorized again once one is.

<a id="sdk.agent.isolation.failed"></a>
**sdk.agent.isolation.failed** · MUST · rows — A failed start, resolve, seal or delivery fails the run, naming the credential and its handle: `agent <id>: credential <name> (handle <handle>) was not delivered: <why>`.

<a id="sdk.agent.isolation.ending"></a>
**sdk.agent.isolation.ending** · MUST · rows — The agent ends a run as it would without isolation; the executor stops every live sidecar in the batch that ends it ([ending.sidecars.stopped](../roles/executor.md#ending.sidecars.stopped)).

<a id="sdk.agent.isolation.local"></a>
**sdk.agent.isolation.local** · MUST · ts — `@corbits-experimental/core-local` runs such an agent unchanged: its default isolation adapter runs the same `tools` in-process sidecars, and `secrets` gives its default secrets adapter each credential by handle.

<a id="sdk.agent.authorization.request"></a>
**sdk.agent.authorization.request** · MUST · rows — Every tool call is an `access.decide` request in these access words ([port.access.words](../roles/access.md#port.access.words)), which a policy (an `access-static` rule, a grant pattern, a Cedar policy) matches:

| field      | value                   |
| ---------- | ----------------------- |
| `agent`    | `agent:<AgentSpec.id>`  |
| `action`   | `tool:<tool name>`      |
| `resource` | `run:<runId>`           |
| `context`  | `{ callId, arguments }` |

<a id="sdk.agent.authorization.declined"></a>
**sdk.agent.authorization.declined** · MUST · rows — A declined approval answers the call `The request to run <name> was declined: <reason>`, the reason quoted as the person wrote it (a full stop added only when it ends in none).

<a id="sdk.agent.authorization.kept-apart"></a>
**sdk.agent.authorization.kept-apart** · MUST · ts — Two agents sharing one tools port are kept apart by their `tools` even under an allow-all policy.

<a id="sdk.agent.op-tool.signature"></a>
**sdk.agent.op-tool.signature** · MUST · rows — `asTool(op, { name?, description, result? }): OpTool` offers one of a module's ops to the model among `tools`.

<a id="sdk.agent.op-tool.name"></a>
**sdk.agent.op-tool.name** · MUST · rows — The tool is named `name`, or the op's name.

<a id="sdk.agent.op-tool.input-schema"></a>
**sdk.agent.op-tool.input-schema** · MUST · rows — An op tool's `inputSchema` is the op's input shape as JSON Schema.

<a id="sdk.agent.op-tool.unfit"></a>
**sdk.agent.op-tool.unfit** · MUST · rows — An op tool's arguments are checked against the op's input first: arguments that do not fit answer the call as an error (`<tool>: <what does not fit>`) the model reads, and nothing is asked of access or called.

<a id="sdk.agent.op-tool.access"></a>
**sdk.agent.op-tool.access** · MUST · rows — A call that fits is asked of access as any tool call is.

<a id="sdk.agent.op-tool.issues"></a>
**sdk.agent.op-tool.issues** · MUST · ts — Allowed, the agent issues the module's intent, served by the adapter under the module's name ([exec.module.served](../roles/executor.md#exec.module.served)).

<a id="sdk.agent.op-tool.answer"></a>
**sdk.agent.op-tool.answer** · MUST · ts — The agent answers an op tool's call with the op's output as JSON text, or as `result(output)` says (text or blocks), or `<tool> failed: <message>` for a failure.

<a id="sdk.agent.op-tool.result-hashed"></a>
**sdk.agent.op-tool.result-hashed** · MUST · ts — `result` is hashed only when given.

<a id="sdk.agent.op-tool.not-listed"></a>
**sdk.agent.op-tool.not-listed** · MUST · rows — The tools port never sees an op tool.

<a id="sdk.agent.op-tool.carried"></a>
**sdk.agent.op-tool.carried** · MUST · rows — The agent's director carries an op tool's module (`Director.modules`), and its hash names the op as `<module>@<version>/<op>`.

<a id="sdk.agent.run-tool.signature"></a>
**sdk.agent.run-tool.signature** · MUST · rows — `asTool(child, { name, description, input?, pool?, scheduleToStartMs?, wait, result? }): SpawnTool` offers a run to the model among `tools`.

Example `agent/define.jsonl#a-run-tool-wait-that-is-no-boolean`:

```json
{
  "given": {
    "agent": {
      "id": "lead",
      "systemPrompt": "Go.",
      "source": { "sourceId": "test", "model": "m" },
      "tools": [
        {
          "name": "review",
          "description": "Ask a board",
          "spawn": { "child": { "ref": "board/legal" }, "wait": "yes" }
        }
      ]
    }
  },
  "answer": { "refused": { "code": "spawn-wait" } }
}
```

<a id="sdk.agent.run-tool.child"></a>
**sdk.agent.run-tool.child** · MUST · rows — `child` is a held `Director` or `{ ref, hash? }`, `ref` a name or a function of the call's arguments, and `pool` a name or such a function.

Example `agent/define.jsonl#a-run-tool-ref-that-is-no-name`:

```json
{
  "given": {
    "agent": {
      "id": "lead",
      "systemPrompt": "Go.",
      "source": { "sourceId": "test", "model": "m" },
      "tools": [
        {
          "name": "review",
          "description": "Ask a board",
          "spawn": { "child": { "ref": "Board" }, "wait": true }
        }
      ]
    }
  },
  "answer": { "refused": { "code": "spawn-ref" } }
}
```

<a id="sdk.agent.run-tool.schedule"></a>
**sdk.agent.run-tool.schedule** · MUST · rows — `scheduleToStartMs`, a positive integer, is how long the child's work may wait for an executor, its start or later, before the node ends it ([run.unserved.bound](../common/run.md#run.unserved.bound)).

Example `agent/define.jsonl#a-run-tool-schedule-to-start-of-0`:

```json
{
  "given": {
    "agent": {
      "id": "lead",
      "systemPrompt": "Go.",
      "source": { "sourceId": "test", "model": "m" },
      "tools": [
        {
          "name": "review",
          "description": "Ask a board",
          "spawn": {
            "child": { "ref": "board/legal" },
            "wait": true,
            "scheduleToStartMs": 0
          }
        }
      ]
    }
  },
  "answer": { "refused": { "code": "spawn-schedule" } }
}
```

<a id="sdk.agent.run-tool.schedule.end"></a>
**sdk.agent.run-tool.schedule.end** · MUST · rows — The call reads the node's end of the child, `schedule-to-start-exceeded` ([run.unserved.code.not-taken](../roles/node.md#run.unserved.code.not-taken)) or `unserved-after-start` ([run.unserved.code.taken](../roles/node.md#run.unserved.code.taken)), as the child's end.

<a id="sdk.agent.run-tool.input"></a>
**sdk.agent.run-tool.input** · MUST · rows — `input`, a shape, is the tool's `inputSchema` and what its arguments must fit, as an op tool's (`sdk.agent.op-tool.input`).

<a id="sdk.agent.run-tool.access"></a>
**sdk.agent.run-tool.access** · MUST · rows — A call asks access once, in the director's word (Children by name, `sdk.children.access`):

| field      | value                                                    |
| ---------- | -------------------------------------------------------- |
| `agent`    | `agent:<AgentSpec.id>`                                   |
| `action`   | `director:<ref>`, or `director:<ref>@<pool>` with a pool |
| `resource` | `run:<runId>`                                            |
| `context`  | `{ callId, ref, pool?, tool, arguments }`                |

<a id="sdk.agent.run-tool.spawned"></a>
**sdk.agent.run-tool.spawned** · MUST · rows — Allowed, or approved through the call's approval gate, the agent appends `child.spawned`, the call's arguments its input.

<a id="sdk.agent.run-tool.wait"></a>
**sdk.agent.run-tool.wait** · MUST · rows — With `wait: true` the call is answered by the child's end: its output as JSON text.

<a id="sdk.agent.run-tool.wait.result"></a>
**sdk.agent.run-tool.wait.result** · MUST · rows — With `wait: true` and a `result`, the call is answered as `result(output)` says.

<a id="sdk.agent.run-tool.wait.failed"></a>
**sdk.agent.run-tool.wait.failed** · MUST · rows — With `wait: true` the call is answered by an error naming the failure for a child that did not complete.

<a id="sdk.agent.run-tool.no-wait.answer"></a>
**sdk.agent.run-tool.no-wait.answer** · MUST · rows — With `wait: false` the call is answered at once, `{"childRunId": "<id>"}`.

<a id="sdk.agent.run-tool.no-wait.end"></a>
**sdk.agent.run-tool.no-wait.end** · MUST · rows — With `wait: false` the child's end reaches the agent later as a user turn, `run <id> (<ref>) completed: <output>`, which asks the model as a message does (`show` may say otherwise).

<a id="sdk.agent.run-tool.denied"></a>
**sdk.agent.run-tool.denied** · MUST · rows — Denied, the model reads `Permission denied: <tool> (director:<ref>@<pool>) is not allowed: <reason>`.

<a id="sdk.agent.run-tool.no-name"></a>
**sdk.agent.run-tool.no-name** · MUST · rows — A ref or pool the arguments give that is no name answers the call as an error the model reads, asking nothing.

<a id="sdk.agent.run-tool.held"></a>
**sdk.agent.run-tool.held** · MUST · rows — A held director is in the agent's `directors`; a named one is not.

<a id="sdk.extend.signature"></a>
**sdk.extend.signature** · MUST · unchecked — `extend(director, layer): Director` is the one supported way to wrap a director, an agent or a workflow alike.

<a id="sdk.extend.layer"></a>
**sdk.extend.layer** · MUST · unchecked — `Layer = { id, ref?, modules?, directors?, decide(ctx) }`.

<a id="sdk.extend.decides"></a>
**sdk.extend.decides** · MUST · ts — The layer decides every cause.

<a id="sdk.extend.context"></a>
**sdk.extend.context** · MUST · ts — `ctx` is a `LayerContext`: `state`, `cause`, `id`, `mine` and `inner`.

<a id="sdk.extend.context.id"></a>
**sdk.extend.context.id** · MUST · ts — `id(name)`: the layer's own id for `name`, `<id>__<name>`, for the timers, gates and intents it makes.

<a id="sdk.extend.context.mine"></a>
**sdk.extend.context.mine** · MUST · ts — `mine`: the `name` when the cause answers one of those the layer makes (an outcome of its intent, its timer firing, an answer to its gate), else undefined.

<a id="sdk.extend.inner"></a>
**sdk.extend.inner** · MUST · ts — `inner(cause?, director?)`: what `director` (default the wrapped one, or any of `directors`) decides on `cause` (default this one) and the state without the layer's own.

<a id="sdk.extend.inner.state"></a>
**sdk.extend.inner.state** · MUST · ts — The state `inner` decides on holds no timer, gate or intent in flight whose id begins `<id>__`.

Why: so an agent never waits on what its layer keeps.

<a id="sdk.extend.inner.foreign"></a>
**sdk.extend.inner.foreign** · MUST · ts — `inner` never hands a director a cause of a module it does not carry, nor one of the layer's own ids: for those it returns `[]`.

<a id="sdk.extend.ref"></a>
**sdk.extend.ref** · MUST · ts — The new director's `ref` is `ref`, a name, or the wrapped director's.

<a id="sdk.extend.hash"></a>
**sdk.extend.hash** · MUST · ts — The new director's `hash` is derived from the wrapped director's ref and hash, `id`, `ref`, the modules' refs, the `directors`' refs and hashes and the source of `decide`.

<a id="sdk.extend.tools"></a>
**sdk.extend.tools** · MUST · ts — The new director's `tools` are the wrapped director's and the `directors'`, each once.

<a id="sdk.extend.modules"></a>
**sdk.extend.modules** · MUST · ts — The new director's `modules` are the wrapped director's, the `directors'` and the layer's.

<a id="sdk.extend.directors"></a>
**sdk.extend.directors** · MUST · ts — The new director's `directors` are the wrapped director's and the `directors'` child directors.

<a id="sdk.extend.throws"></a>
**sdk.extend.throws** · MUST · ts

| key           | when                                                          | answer |
| ------------- | ------------------------------------------------------------- | ------ |
| `ref`         | `extend` on a `ref` that is not a name                        | throws |
| `id`          | `extend` on an `id` that is not letters, digits and `_`       | throws |
| `overlap`     | `extend` on a wrapped layer whose prefix overlaps this one's  | throws |
| `tool-prefix` | `extend` on a wrapped tool whose name already begins `<id>__` | throws |
| `two-tools`   | `extend` on two different tools of one name                   | throws |

Why (`id`): every id the SDK mints begins with a lower-case word and `-`, so it cannot begin `<id>__`.

<a id="sdk.extend.own-ids"></a>
**sdk.extend.own-ids** · MUST · unchecked — A hand-written director's own ids are its author's to keep apart.

<a id="sdk.workflow.step.calls"></a>
**sdk.workflow.step.calls** · MUST · unchecked — A step builder's first argument is what the step calls: `run(writer)` runs a director.

<a id="sdk.workflow.step.after"></a>
**sdk.workflow.step.after** · MUST · ts — `after` is written only to order a step behind one it does not read (When and firstOf, below, states the whole rule, `sdk.workflow.when`).

<a id="sdk.workflow.code.places"></a>
**sdk.workflow.code.places** · MUST · unchecked — Code enters a workflow in one of two places, and which one is decided by what the code does:

| the code                                                   | is                      | runs                                 | the log records                |
| ---------------------------------------------------------- | ----------------------- | ------------------------------------ | ------------------------------ |
| decides: compares, branches, shapes, validates, computes   | a function              | inside `decide`, on the step's input | the step's output, or its skip |
| acts: calls a service, reads the clock, the network, a key | a tool or a module's op | behind a port, by the executor       | the intent and its outcome     |

<a id="sdk.function.pure"></a>
**sdk.function.pure** · MUST · unchecked — A **function** is pure code a definition holds: given a value, it answers JSON and reads nothing else (no clock, no randomness, no network, no state).

Why: `decide` answers the same for the same log ([director.decide.pure](../roles/director.md#director.decide.pure)).

<a id="sdk.function.arrow"></a>
**sdk.function.arrow** · MUST · ts — A function is an arrow, whose source text is part of the workflow's hash.

<a id="sdk.function.wasm"></a>
**sdk.function.wasm** · MUST · ts — A function is otherwise an export of a WebAssembly library in any language, hashed by the library's bytes and its name (A function in another language, below, `sdk.function.abi`).

<a id="sdk.function.places"></a>
**sdk.function.places** · MUST · unchecked — A workflow holds functions in four places: what a `compute` step computes, a loop's `while` and `carry`, and a receive's `where`; a director's `decide` is one too.

<a id="sdk.function.recorded-once"></a>
**sdk.function.recorded-once** · MUST · ts — A function's answer is recorded once (a compute's output, a loop's next iteration or its end, the input a receive took) and read from the log afterwards, never worked out again.

<a id="sdk.function.never-acts"></a>
**sdk.function.never-acts** · MUST · unchecked — Code that acts is never a function: a `tool` step calls a tool, a `call` step a module's op (Modules, below), and the executor records both.

<a id="sdk.workflow.define.signature"></a>
**sdk.workflow.define.signature** · MUST · unchecked — `defineWorkflow({ id, steps, tools?, accepts?, output? })` checks the steps and returns one `Director`.

<a id="sdk.workflow.define.tools.offered"></a>
**sdk.workflow.define.tools.offered** · MUST · ts — The director offers `tools` as given, as an agent does.

<a id="sdk.workflow.define.accepts"></a>
**sdk.workflow.define.accepts** · MUST · ts — `accepts` is a shape (an arktype type, as a module's op declares its input) every run's input must fit.

<a id="sdk.workflow.define.accepts.unfit"></a>
**sdk.workflow.define.accepts.unfit** · MUST · ts — A run's input that does not fit `accepts` fails the run before any step starts, with `code: "invalid-input"` and a message saying what does not fit.

<a id="sdk.workflow.define.output.any-step"></a>
**sdk.workflow.define.output.any-step** · MAY · unchecked — `output` may read any step.

<a id="sdk.workflow.define.throws.message"></a>
**sdk.workflow.define.throws.message** · MUST · rows — What `defineWorkflow` throws on each case of [sdk.workflow.define.refuses](../roles/sdk.md#sdk.workflow.define.refuses) names the workflow, then the step (or `its output`) and what to change (`workflow order: step ship: ...`).

Example `workflow/stored/presence.jsonl#defineworkflow-refuses-a-step-that-reads-the-error-of-a-step`:

```json
{
  "given": {
    "workflow": {
      "id": "w",
      "steps": {
        "a": { "compute": "a" },
        "b": {
          "compute": "b",
          "after": ["a"],
          "input": { "from": "steps.a.error" }
        }
      }
    },
    "registry": {
      "functions": {
        "a": { "fn": "const", "value": 1 },
        "b": { "fn": "const", "value": 1 }
      }
    }
  },
  "answer": { "refused": { "code": "error-read" } }
}
```

<a id="sdk.workflow.define.directors"></a>
**sdk.workflow.define.directors** · MUST · ts — A workflow's `directors` are the directors its steps, loops and maps start.

Why: so `directorRegistry([review])` ([director.registry.resolves](../common/director.md#director.registry.resolves)) resolves every ref a run of it spawns.

<a id="sdk.workflow.define.hash"></a>
**sdk.workflow.define.hash** · MUST · ts — A workflow's hash covers the steps, each with the steps it comes after, the `tools` ([sdk.workflow.define.hash.tools](#sdk.workflow.define.hash.tools)), each child director's ref and hash, the source text of each function it holds, and the expression of its shapes.

<a id="sdk.workflow.define.hash.after-read"></a>
**sdk.workflow.define.hash.after-read** · MUST · rows — Writing a step a step reads in its `after` as well changes neither the hash nor the run.

<a id="sdk.workflow.define.hash.tools"></a>
**sdk.workflow.define.hash.tools** · MUST · ts — A workflow's hash covers the definitions of its `tools` alone: a whole tool value with its handler is taken as its definition, as an agent takes one ([director.tools.definition-alone](../roles/director.md#director.tools.definition-alone)).

<a id="sdk.workflow.step.options"></a>
**sdk.workflow.step.options** · MUST · unchecked — Every step takes `after?` (steps it comes after without reading them, `when-firstof.after`), `input?` (a selector), `onFailure?` or `compensate?` (the step to route to once it has failed for good, `running.routes`), `timeoutMs?` (but a race) and `when?`.

<a id="sdk.workflow.step.options-last"></a>
**sdk.workflow.step.options-last** · MUST · unchecked — A step's options are the last argument, left out when there are none.

<a id="sdk.workflow.step.run.waits"></a>
**sdk.workflow.step.run.waits** · MUST · unchecked — A `run` step waits on the child alone: the child's end comes as `input.childEnded` ([child.end.cause](../roles/director.md#child.end.cause)).

<a id="sdk.workflow.step.loop.context"></a>
**sdk.workflow.step.loop.context** · MUST · unchecked — `context` is `LoopContext = { input, output, iteration }`, `iteration` the number of the iteration that just ran, from 1, and `output` an agent body's reply, a string.

<a id="sdk.workflow.step.loop.state"></a>
**sdk.workflow.step.loop.state** · MUST · unchecked — Loop iterations are child runs; the parent's `runState.children` projection is the loop's state.

<a id="sdk.workflow.step.map.item.kind"></a>
**sdk.workflow.step.map.item.kind** · MUST · unchecked — A map's step is any step but a map.

<a id="sdk.workflow.step.returns"></a>
**sdk.workflow.step.returns** · MUST · ts — `returns` on a `run`, a `tool` or a `compute` is a shape the step's output must fit.

<a id="sdk.workflow.step.returns.parsed"></a>
**sdk.workflow.step.returns.parsed** · MUST · ts — A reply that is text (an agent's) is parsed as JSON first (a compute's answer is JSON already), and what fits `returns` is the step's output, as JSON.

<a id="sdk.workflow.step.returns.unfit"></a>
**sdk.workflow.step.returns.unfit** · MUST · ts — A reply that does not parse or fit `returns` fails the step with `code: "invalid-output"`, through `retry` and `onFailure` like any failure; a compute's, for good.

<a id="sdk.workflow.step.returns.paths"></a>
**sdk.workflow.step.returns.paths** · MUST · ts — The paths read from a step's output are checked against its `returns` (`selectors.shape`).

<a id="sdk.workflow.child.shape"></a>
**sdk.workflow.child.shape** · MUST · unchecked — A `run` or a `loop` (a map's step and a race's racer too) starts a `Child`: a `Director` the workflow holds, or a `NamedChild = { ref, hash?, refs? }` it does not.

<a id="sdk.workflow.child.held"></a>
**sdk.workflow.child.held** · MUST · ts — A held director is in the workflow's `directors` ([director.holds](../roles/director.md#director.holds)).

Why: whoever runs the workflow runs the child too.

<a id="sdk.workflow.child.hash-alike"></a>
**sdk.workflow.child.hash-alike** · MUST · ts — A held director and the same one named `{ ref, hash }` hash the workflow alike.

<a id="sdk.workflow.child.start-asks-nothing"></a>
**sdk.workflow.child.start-asks-nothing** · MUST · unchecked — Starting a run in a pool with `POST /runs` asks nothing.

Why: the pool there is the starter's choice.

<a id="sdk.workflow.when.every-step-event"></a>
**sdk.workflow.when.every-step-event** · MUST · unchecked — Once the workflow has ended every step has an event.

Why: so the log alone says what ran and what was left out, and why.

<a id="sdk.workflow.when.output.refused-message"></a>
**sdk.workflow.when.output.refused-message** · MUST · rows — The refunds workflow below with `output: from("steps.pay.output")` is refused:

```text
workflow refunds: its output: when reply completed, steps.pay.output has no value; read it inside firstOf, with what to read instead
```

<a id="sdk.workflow.when.never-runs.message"></a>
**sdk.workflow.when.never-runs.message** · MUST · rows — The refunds workflow below with `reply` reading `list([from("steps.pay.output"), from("steps.review.output")])` is refused with:

```text
workflow refunds: step reply: can never run: pay runs only when steps.route.output is "pay", and review runs only when steps.route.output is "review"; read steps that exclude each other through firstOf
```

<a id="sdk.workflow.when.never-runs.read-in-output"></a>
**sdk.workflow.when.never-runs.read-in-output** · MAY · unchecked — Reading the step in the workflow's `output` is how to make such runs fail.

<a id="sdk.workflow.when.early"></a>
**sdk.workflow.when.early** · MAY · unchecked — A run completes early the same way as a branch: the steps it no longer needs are skipped, and the workflow's `output` reads `firstOf` what did run.

<a id="sdk.workflow.race.signature"></a>
**sdk.workflow.race.signature** · MUST · unchecked — `race({ name: racer, ... }, { after?, input?, when?, onFailure? })` is a step whose racers wait together, and the first to settle decides it.

<a id="sdk.workflow.race.start.skipped"></a>
**sdk.workflow.race.start.skipped** · MUST · ts — A racer not started is `step.skipped { stepId, by }`, `by` the winner.

<a id="sdk.workflow.race.branch"></a>
**sdk.workflow.race.branch** · MAY · unchecked — The steps after a race read who won: `equals(from("steps.answer.output.winner"), literal("approved"))`.

<a id="sdk.workflow.race.deadline.only"></a>
**sdk.workflow.race.deadline.only** · MUST · unchecked — A step's `timeoutMs` ([sdk.workflow.running.timeout.fails](../roles/sdk.md#sdk.workflow.running.timeout.fails)) is the only deadline a `call` or a `send` can have.

<a id="sdk.workflow.race.deadline.answer"></a>
**sdk.workflow.race.deadline.answer** · MAY · unchecked — A deadline that is an answer, not a failure, one of several things that may happen first, is a race with a `wait` (examples `05-workflow-time-and-events/05-a-wait-and-a-deadline` and `05-workflow-time-and-events/06-a-person-or-a-deadline`).

<a id="sdk.workflow.race.receives"></a>
**sdk.workflow.race.receives** · MAY · unchecked — Two of a module's inputs that may come first, such as an order shipped and a customer withdrawing it, are a race of two `receive`s (example `05-workflow-time-and-events/09-whichever-event-comes-first`).

<a id="sdk.workflow.selectors.data"></a>
**sdk.workflow.selectors.data** · MUST · ts — A selector says what a step reads, and is data: one helper per selector, each answering the plain object it stands for.

<a id="sdk.workflow.selectors.same-hash"></a>
**sdk.workflow.selectors.same-hash** · MUST · ts — A workflow written with the selector objects themselves is the same workflow, with the same hash.

<a id="sdk.workflow.selectors.helpers"></a>
**sdk.workflow.selectors.helpers** · MUST · ts — Each helper and what it reads:

| helper             | reads                                                                                  |
| ------------------ | -------------------------------------------------------------------------------------- |
| `from(path)`       | a path: `input...` or `steps.<id>.input`, `.output`, `.error`                          |
| `literal(value)`   | the value itself                                                                       |
| `object({ k: s })` | an object of what each selector reads                                                  |
| `list([s, ...])`   | a list of what each selector reads                                                     |
| `firstOf(s, ...)`  | the first of its operands that has a value, in the order listed, once all have settled |
| `equals(a, b)`     | whether its two operands are the same JSON                                             |
| `merge(s, ...)`    | its operands' objects spread in order, a later key winning                             |

<a id="sdk.workflow.selectors.path"></a>
**sdk.workflow.selectors.path** · MUST · ts — A path is dot-separated keys, each optionally followed by indices as `[0]`: `input.cents`, `steps.validate.output.channels[0]`.

<a id="sdk.workflow.selectors.object-list"></a>
**sdk.workflow.selectors.object-list** · MAY · unchecked — A step that reads several agents' replies builds them with `object` or `list`: `object({ style: from("steps.style.output"), facts: from("steps.facts.output") })`.

Why: `object` and `list` build a value from several selectors, and an agent step's output is its reply, a string.

<a id="sdk.workflow.selectors.first-of.no-output"></a>
**sdk.workflow.selectors.first-of.no-output** · MUST · ts — A step that did not run, or has not completed, has no output.

<a id="sdk.workflow.selectors.first-of.none"></a>
**sdk.workflow.selectors.first-of.none** · MUST · ts — When none of its operands has a value `firstOf` does not resolve.

<a id="sdk.workflow.selectors.merge"></a>
**sdk.workflow.selectors.merge** · MUST · ts — `merge` spreads the objects its operands resolve to; an operand that is not an object (a list, a string, null) does not resolve, saying what it was.

<a id="sdk.workflow.selectors.merge.use"></a>
**sdk.workflow.selectors.merge.use** · MAY · unchecked — Use `merge` in place of `object` when the field names are not known in advance, such as adding fields to the run's input (example `04-workflow-failure/04-a-step-after-several`).

<a id="sdk.workflow.selectors.compute"></a>
**sdk.workflow.selectors.compute** · MUST · unchecked — Anything more (a comparison, arithmetic, a reshaping) is a `compute`.

<a id="sdk.workflow.selectors.shape.checked"></a>
**sdk.workflow.selectors.shape.checked** · MUST · ts — A path is also checked, when the workflow is defined, against the shape already declared for the value it reads:

| value                                               | shape                                                                           |
| --------------------------------------------------- | ------------------------------------------------------------------------------- |
| `input`                                             | the workflow's `accepts`                                                        |
| a run's, a tool's or a compute's output             | its `returns`                                                                   |
| a module op's input (`steps.<id>.input`) and output | the op's input and output                                                       |
| a receive's output                                  | the receive's input                                                             |
| a map's output                                      | a list of its item's output, each item possibly null when it tolerates failures |

<a id="sdk.workflow.selectors.shape.refused"></a>
**sdk.workflow.selectors.shape.refused** · MUST · ts — A path naming a key the shape does not declare, a field of a list or of a primitive, or an index past a fixed-length list is refused, naming the step and what the shape has:

```
workflow order: step draft: steps.validate.output.sumary cannot resolve: steps.validate.output declares no sumary; it is an object of cents, channels, id, review, summary
```

<a id="sdk.workflow.selectors.shape.may-lack"></a>
**sdk.workflow.selectors.shape.may-lack** · MUST · ts — Outside `firstOf`, a path the value may lack is refused too (an optional key, a union some of whose forms lack it, a null item of a tolerant map).

<a id="sdk.workflow.selectors.shape.first-of"></a>
**sdk.workflow.selectors.shape.first-of** · MUST · ts — Inside `firstOf`, one form of the value having the path is enough.

Why: So `firstOf` is how a selector reads anything that may be missing, a step that may not have run or a key that may not be there.

<a id="sdk.workflow.selectors.shape.structure-only"></a>
**sdk.workflow.selectors.shape.structure-only** · MUST · ts — Only a shape's structure is checked, not its constraints, and not the result of a transform.

<a id="sdk.workflow.selectors.no-path-types"></a>
**sdk.workflow.selectors.no-path-types** · MUST · unchecked — There are no compile-time path types.

<a id="sdk.workflow.running.start"></a>
**sdk.workflow.running.start** · MUST · unchecked — A step starts once it is ready (When and firstOf) and the workflow has not ended.

<a id="sdk.workflow.running.order.hash"></a>
**sdk.workflow.running.order.hash** · MUST · rows — The definition hash sorts keys the same way, so two definitions with one hash write one log, whether written in code or loaded from a stored document whose keys come in another order.

<a id="sdk.workflow.running.order.after"></a>
**sdk.workflow.running.order.after** · MAY · unchecked — A step that must start first says so with `after`.

<a id="sdk.workflow.running.route.compensate"></a>
**sdk.workflow.running.route.compensate** · MUST · ts — With `compensate` the step it names runs (it cleans up, and may read the error) and the failure is not handled: the run ends failed with the step's own error, its `message` and `code` unchanged.

<a id="sdk.workflow.running.route.compensate.parent"></a>
**sdk.workflow.running.route.compensate.parent** · MUST · ts — A parent's route over a run that ended failed after a compensation is handed that same error.

<a id="sdk.workflow.running.end.compensation"></a>
**sdk.workflow.running.end.compensation** · MUST · ts — A step that ran as a compensation is not among the steps whose error fails the run, so a compensation that fails, wherever it is written, never replaces the error it compensates for.

<a id="sdk.workflow.running.values"></a>
**sdk.workflow.running.values** · MUST · unchecked — Values cross steps and runs as protocol refs ([value.ref.inline](../common/value.md#value.ref.inline)): `jsonRef` for step inputs and outputs and the run's output, `textRef` for an agent's reply.

<a id="sdk.module.carried"></a>
**sdk.module.carried** · MUST · ts — The workflow's director carries each module its `call` and `receive` steps name ([module.declared.director](../common/module.md#module.declared.director)).

<a id="sdk.module.hash"></a>
**sdk.module.hash** · MUST · ts — The workflow's hash names each module's op or input its steps name as `<module>@<version>/<op or input>`.

<a id="sdk.module.call"></a>
**sdk.module.call** · MUST · ts — `call(op, { retry?, timeoutMs?, onFailure? })` calls one of the module's ops with the step's input.

<a id="sdk.module.call.invalid-input"></a>
**sdk.module.call.invalid-input** · MUST · ts — An input that does not fit the op's input shape fails the `call` step for good with `code: "invalid-input"`, naming the op.

<a id="sdk.module.call.output"></a>
**sdk.module.call.output** · MUST · ts — The op's output is the `call` step's.

<a id="sdk.module.call.failure"></a>
**sdk.module.call.failure** · MUST · ts — The op's failure is the `call` step's, through `retry` and `onFailure` as for any step.

<a id="sdk.module.call.attempt"></a>
**sdk.module.call.attempt** · MUST · ts — Every attempt of a `call` step has its own intent id and the same idempotency key, `<runId>/call-<stepId>` ([module.key.workflow-step](../roles/sdk.md#module.key.workflow-step)), which the intent records ([module.key.recorded](../roles/executor.md#module.key.recorded)) and the executor gives the adapter as it is ([module.key.given](../roles/executor.md#module.key.given)).

Why: a provider asked again for an attempt that did land charges once, and another run of the workflow charges anew.

<a id="sdk.module.receive"></a>
**sdk.module.receive** · MUST · ts — `receive(moduleInput, { where?, timeoutMs?, onFailure? })` waits for one of the module's inputs, `moduleInput` its handle.

<a id="sdk.module.receive.input"></a>
**sdk.module.receive.input** · MUST · ts — A receive has no default input: its `input`, when given, is what it is waiting for (say, the charge whose receipt it wants), and `where(data, input)` is asked with both.

<a id="sdk.module.receive.held"></a>
**sdk.module.receive.held** · MUST · ts — When a `receive` step starts it takes the first input of its module input the run already holds that `where` (default: any) takes.

Why: an input that arrived early is not missed.

<a id="sdk.module.receive.arrives"></a>
**sdk.module.receive.arrives** · MUST · ts — A `receive` step that takes no held input when it starts takes the first that arrives.

<a id="sdk.module.receive.awaits"></a>
**sdk.module.receive.awaits** · MUST · ts — Until an input arrives the `receive` step awaits a signal named for the input's kind (`signal.awaited { stepId, signalName: "input.<module>:<name>" }`, abandoned with `signal.abandoned` once the step completes or fails).

Why: the run's report waits on `"input"` and a node's `run` returns at once, its deadline left armed ([readers.settled](../common/readers.md#readers.settled), [readers.settled.timer-pending](../common/readers.md#readers.settled.timer-pending)).

<a id="sdk.module.receive.where-throws"></a>
**sdk.module.receive.where-throws** · MUST · ts — A `where` that throws fails the step with `code: "receive-function"`.

<a id="sdk.module.receive.order"></a>
**sdk.module.receive.order** · MUST · ts — An input is taken by one step at most ([step.takes-input.once](../common/step.md#step.takes-input.once)): one that arrives goes to the first running `receive` of its kind, in step-id order (a map's items after the map), whose `where` takes it, and no other sees it.

<a id="sdk.module.receive.started"></a>
**sdk.module.receive.started** · MUST · ts — A step that starts takes the first input, in log order, that it takes and no step has taken, however early it came, so two steps started together share out what had arrived in their order.

<a id="sdk.module.receive.replay"></a>
**sdk.module.receive.replay** · MUST · ts — The step's `step.completed` records the input as `inputId`, its data the step's output ([step.takes-input](../roles/director.md#step.takes-input)), so replaying the log, or a director of another hash reading it, reaches the same answer.

Why: replaying the log, or a director of another hash reading it, reaches the same answer.

<a id="sdk.wasm.load"></a>
**sdk.wasm.load** · MUST · rows — `await wasm(bytes)` loads a WebAssembly library, a `WasmLibrary` whose exports are functions, under function ABI 1 (the appendix).

Example `wasm/abi.jsonl#functions-and-an-unknown-one`:

```json
{
  "given": {
    "module": {
      "hex": "0061736d01000000010f0360017f017f60027f7f017e60000002100103656e76066d656d6f727902010102030302000107100205616c6c6f63000004626f6f6d00010a0b0205004180080b0300000b0b0100"
    },
    "calls": [{ "fn": "bang", "args": [] }]
  },
  "answer": {
    "functions": ["boom"],
    "calls": [{ "refused": { "code": "unknown-function" } }]
  }
}
```

<a id="sdk.wasm.fn"></a>
**sdk.wasm.fn** · MUST · ts — `.fn(name)` gives one of a `WasmLibrary`'s functions, which goes in any function slot as an arrow would: what a `compute` computes, a loop's `while` and `carry`, a receive's `where`, a director's `decide`.

<a id="sdk.wasm.rust.director"></a>
**sdk.wasm.rust.director** · MUST · unchecked — A director in Rust is a function of `(state, cause)`, a tuple, answering commands with the crate's `director` types (`State`, `Cause`, `Command`).

<a id="sdk.define-director"></a>
**sdk.define-director** · MUST · ts — `defineDirector({ id, decide, tools? })` makes a director of a `decide` the application holds, such as a wasm export, giving it the id, a name, and the tools that code in another language cannot supply.

<a id="sdk.define-director.hash"></a>
**sdk.define-director.hash** · MUST · ts — A `defineDirector` director's hash covers all three: its `id`, its `decide` and its `tools`.

<a id="sdk.define-director.id-name"></a>
**sdk.define-director.id-name** · MUST · ts — `defineDirector` throws on an `id` that is not a name.

<a id="sdk.define-director.unmodified"></a>
**sdk.define-director.unmodified** · MUST · unchecked — A `defineDirector` director runs on the unmodified executor (example `10-under-the-hood/02-a-director-in-rust`).

<a id="sdk.wasm.fn.unknown"></a>
**sdk.wasm.fn.unknown** · MUST · rows — `.fn` refuses a name the library does not export.

Example `wasm/abi.jsonl#functions-and-an-unknown-one`:

```json
{
  "given": {
    "module": {
      "hex": "0061736d01000000010f0360017f017f60027f7f017e60000002100103656e76066d656d6f727902010102030302000107100205616c6c6f63000004626f6f6d00010a0b0205004180080b0300000b0b0100"
    },
    "calls": [{ "fn": "bang", "args": [] }]
  },
  "answer": {
    "functions": ["boom"],
    "calls": [{ "refused": { "code": "unknown-function" } }]
  }
}
```

<a id="sdk.wasm.error"></a>
**sdk.wasm.error** · MUST · rows — A function answering `{ "error": message }` throws `message`, as an arrow would.

Example `wasm/abi.jsonl#error-answer`:

```json
{
  "given": {
    "module": {
      "hex": "0061736d01000000010f0360017f017f60027f7f017e60000002100103656e76066d656d6f727902010102030302000107110205616c6c6f63000005726f75746500010a110205004180080b0900429680808080020b0b1c010041100b167b226572726f72223a226e6f207469636b657473227d"
    },
    "calls": [{ "fn": "route", "args": [1] }]
  },
  "answer": { "functions": ["route"], "calls": [{ "error": "no tickets" }] }
}
```

<a id="sdk.wasm.fails-slot"></a>
**sdk.wasm.fails-slot** · MUST · ts — Each throw of a wasm function fails the slot as any function's throw does: `compute-function`, `loop-function`, `receive-function`, or, in a `decide`, `director-error` ([exec.decide.throws](../roles/executor.md#exec.decide.throws)).

<a id="sdk.wasm.hash"></a>
**sdk.wasm.hash** · MUST · ts — A definition's hash names a wasm function by its content address, `sha256-` and the hex SHA-256 of its library's bytes, and its export name.

Why: a new build of the library is a new definition.

<a id="sdk.wasm.hash.no-fuel"></a>
**sdk.wasm.hash.no-fuel** · MUST · unchecked — The fuel a call may spend and how it is charged belong to ABI 1, so they are not in the hash.

<a id="sdk.wasm.bytes-not-logged"></a>
**sdk.wasm.bytes-not-logged** · MUST · unchecked — The library's bytes never reach the log.

<a id="sdk.wasm.no-host"></a>
**sdk.wasm.no-host** · MUST · rows — A wasm function cannot touch the host: it imports nothing but its memory ([abi.imports.other-refused](../roles/sdk.md#abi.imports.other-refused)), so it has no clock, network, file or randomness.

Example `wasm/abi.jsonl#other-imports-refused`:

```json
{
  "given": {
    "module": {
      "hex": "0061736d01000000010f0360017f017f60027f7f017e600000021a0203656e76066d656d6f72790201010203656e76036e6f7700020302010007090105616c6c6f6300010a070105004180080b0b0100"
    },
    "calls": []
  },
  "answer": { "refused": { "code": "imports-other" } }
}
```

<a id="sdk.wasm.fuel.same"></a>
**sdk.wasm.fuel.same** · MUST · rows — The same call spends the same fuel on every machine.

Example `wasm/fuel.jsonl#example-clock`:

```json
{
  "given": {
    "module": { "fixture": "examples/rust/clock/clock.wasm" },
    "memory": { "initial": 16, "maximum": 256 },
    "calls": [{ "fn": "stamp", "input": "null" }],
    "shipped": true
  },
  "answer": {
    "valid": true,
    "calls": [
      {
        "said": "{\"ok\":1.0}",
        "spent": 3199,
        "shipped": "{\"ok\":1.0}",
        "again": 3199
      }
    ]
  }
}
```

<a id="sdk.wasm.fuel.not-time"></a>
**sdk.wasm.fuel.not-time** · MUST · unchecked — Fuel bounds work, not time: the slowest call to run out that was measured took 4.4 s (the appendix).

<a id="sdk.wasm.not-for-tenants"></a>
**sdk.wasm.not-for-tenants** · MUST · unchecked — It is not yet safe to run a tenant's code this way: the rewriter that counts the fuel is tested against seeded random programs and has had no outside review.

<a id="sdk.stored.load"></a>
**sdk.stored.load** · MUST · ts — `loadWorkflow(document, registry: WorkflowRegistry)` loads a workflow written as JSON, as a tool writes it or a database keeps it: what `defineWorkflow` takes, each step and selector as the data its helper answers.

<a id="sdk.stored.named"></a>
**sdk.stored.named** · MUST · ts — What is not data in a stored workflow is named:

| what                                                                          | among                                                                        | as                                                                          |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| a `run`'s or a `loop`'s director                                              | `registry.directors`                                                         | by ref                                                                      |
| the workflow's `tools`                                                        | `registry.tools`                                                             | by name                                                                     |
| a `call`'s op and a `receive`'s input                                         | `registry.modules` (modules made by `defineModule`)                          | `<module>:<name>`, the spelling of its kinds in the log (`payments:charge`) |
| a `compute`'s function, a receive's `where`, and a loop's `while` and `carry` | `registry.functions`, a WebAssembly library or a table of the registry's own |                                                                             |

<a id="sdk.stored.selector"></a>
**sdk.stored.selector** · MUST · ts — A selector is its data: `{ "from": path }`, `{ "literal": value }`, `{ "object": { "k": selector } }`, `{ "list": [selector] }`, `{ "firstOf": [selector] }`, `{ "equals": [a, b] }`, `{ "merge": [selector] }`.

<a id="sdk.stored.same-hash"></a>
**sdk.stored.same-hash** · MUST · ts — A stored workflow loads to the same director, with the same hash, as the same workflow written with `defineWorkflow`.

<a id="sdk.stored.no-version"></a>
**sdk.stored.no-version** · MUST · ts — The name of an op or input in a stored workflow carries no version: the version of the module the registry holds decides it, and the hash records it.

<a id="sdk.stored.module-shapes"></a>
**sdk.stored.module-shapes** · MUST · ts — The shapes of the modules a stored workflow names are the registry's, so its paths into an op's input and output and a receive's input are checked as in code.

<a id="sdk.person.answer.pending"></a>
**sdk.person.answer.pending** · MUST · unchecked — A tool that needs an outside answer returns a pending result (`ToolResult.pending`, [gate.pending](../roles/director.md#gate.pending)), after checking and reshaping what the person should see into `pending.request`.

<a id="sdk.person.answer.reason"></a>
**sdk.person.answer.reason** · MUST · rows — The `input.answer` that answers the gate clears it ([gate.cleared](../roles/director.md#gate.cleared)), and the answer's `content` (its `reason` when it has none) becomes the result ([gate.answer](../roles/director.md#gate.answer)).

<a id="sdk.person.answer.agent"></a>
**sdk.person.answer.agent** · MUST · unchecked — The agent appends the answer as the call's tool result ([gate.answer](../roles/director.md#gate.answer)), so text, choices and attachments reach the model as the blocks they were sent as.

<a id="sdk.person.approval.opens"></a>
**sdk.person.approval.opens** · MUST · rows — An `ask` from access opens an `approval` gate ([gate.approval](../roles/director.md#gate.approval)), for agents only.

<a id="sdk.person.approval.approved"></a>
**sdk.person.approval.approved** · MUST · rows — An answer with `decision: "approved"` runs the call, with no grants.

<a id="sdk.person.gate-timeout"></a>
**sdk.person.gate-timeout** · MUST · ts — With `gateTimeoutMs`, an agent's gate of either kind that nobody answers in time is cleared and its call refused ([gate.stops-waiting](../roles/director.md#gate.stops-waiting)).

<a id="sdk.agent.define.codes"></a>
**sdk.agent.define.codes** · MUST · rows — Each refusal of `defineAgent` ([sdk.agent.define.throws](#sdk.agent.define.throws)) carries, beside its message, a stable `code`:

| key                       | when                                                                                                                                                      | answer                    | example                                                 |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | ------------------------------------------------------- |
| `id-empty`                | the `id` is not a name: it is empty ([name.refusal.name](../common/name.md#name.refusal.name))                                                            | `id-empty`                | `agent/define.jsonl#an-empty-id`                        |
| `id-empty-segment`        | the `id` is not a name: it has an empty segment ([name.refusal.name](../common/name.md#name.refusal.name))                                                | `id-empty-segment`        | `agent/define.jsonl#an-id-with-an-empty-segment`        |
| `id-wildcard`             | the `id` is not a name: it holds `*` ([name.refusal.name](../common/name.md#name.refusal.name))                                                           | `id-wildcard`             |                                                         |
| `id-uppercase`            | the `id` is not a name: it holds an uppercase letter ([name.refusal.name](../common/name.md#name.refusal.name))                                           | `id-uppercase`            |                                                         |
| `id-character`            | the `id` is not a name: it holds a character other than lowercase letters, digits, `-` and `/` ([name.refusal.name](../common/name.md#name.refusal.name)) | `id-character`            | `agent/define.jsonl#an-id-with-a-space`                 |
| `id-too-long`             | the `id` is not a name: it is too long ([name.refusal.name](../common/name.md#name.refusal.name))                                                         | `id-too-long`             |                                                         |
| `max-turns`               | `maxTurns` is not a positive integer                                                                                                                      | `max-turns`               | `agent/define.jsonl#max-turns-of-0`                     |
| `retry-attempts`          | `retry.attempts` is not a positive integer                                                                                                                | `retry-attempts`          | `agent/define.jsonl#no-retry-attempts`                  |
| `retry-backoff`           | `retry.backoffMs` is negative                                                                                                                             | `retry-backoff`           | `agent/define.jsonl#a-negative-retry-backoff`           |
| `compact-at-tokens`       | `compactAtTokens` is not a positive integer                                                                                                               | `compact-at-tokens`       | `agent/define.jsonl#compact-at-tokens-of-0`             |
| `gate-timeout`            | `gateTimeoutMs` is not a positive integer                                                                                                                 | `gate-timeout`            | `agent/define.jsonl#a-gate-timeout-of-0`                |
| `compactor-keep`          | `compactor.keep` is not 0 or a positive integer                                                                                                           | `compactor-keep`          | `agent/define.jsonl#a-compactor-keep-below-0`           |
| `tool-twice`              | two tools have one name                                                                                                                                   | `tool-twice`              | `agent/define.jsonl#two-tools-of-one-name`              |
| `module-twice`            | two modules have one name                                                                                                                                 | `module-twice`            | `agent/define.jsonl#two-modules-of-one-name`            |
| `isolation-without-tools` | `isolation` is given without `tools`                                                                                                                      | `isolation-without-tools` | `agent/define.jsonl#isolation-without-tools`            |
| `credential-name`         | a credential of `isolation.credentials` has an empty name                                                                                                 | `credential-name`         | `agent/define.jsonl#an-empty-credential-name`           |
| `credential-handle`       | a credential's handle is not a protocol id                                                                                                                | `credential-handle`       | `agent/define.jsonl#a-handle-outside-the-id-characters` |
| `spawn-wait`              | a run tool's `wait` is not true or false                                                                                                                  | `spawn-wait`              | `agent/define.jsonl#a-run-tool-wait-that-is-no-boolean` |
| `spawn-schedule`          | a run tool's `scheduleToStartMs` is not a positive integer                                                                                                | `spawn-schedule`          | `agent/define.jsonl#a-run-tool-schedule-to-start-of-0`  |
| `spawn-ref`               | a run tool's literal `ref` is not a name                                                                                                                  | `spawn-ref`               | `agent/define.jsonl#a-run-tool-ref-that-is-no-name`     |
| `spawn-pool`              | a run tool's literal `pool` is not a name                                                                                                                 | `spawn-pool`              | `agent/define.jsonl#a-run-tool-pool-that-is-no-name`    |
| `spawn-hash`              | a run tool gives a `hash` with a `ref` the arguments give                                                                                                 | `spawn-hash`              | `agent/define.jsonl#a-hash-on-a-ref-the-arguments-give` |

Example `agent/define.jsonl#an-empty-id`:

```json
{
  "given": { "agent": { "id": "", "systemPrompt": "Be brief." } },
  "answer": { "refused": { "code": "id-empty" } }
}
```
