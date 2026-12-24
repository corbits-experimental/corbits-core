# Subjects

Generated from the corpus's manifest and schemas. Do not edit. Protocol 0.49.0.

What a testee is asked under each `subject` of `packages/protocol/src/conformance/manifest.json`, and what it answers. The files named here are in that folder; a row's schema gives the exact shape of its `given` and `answer`, and [CONFORMANCE.md](CONFORMANCE.md) how they are run and matched.

- A refusal is `{ refused: { code } }`, and only its code is compared.
- A key whose value is absent is left out, never null, unless a subject says null.
- A row that names a module means the one `modules/registry.json` gives that name, and one that names the integrity scheme `fnv1a64` the one [fixture.scheme](roles/runner.md#fixture.scheme) defines.

Two subjects have no row file of their own:

- `run.replay` is given `{ events }`, a golden log whole, and answers `[{ seq, legal, state }]`, an entry an event: whether it is a legal transition from the events before it, and the whole state after it. A runner compares each `state` with the line of `states/<log>.jsonl` at that seq, exactly ([fixture.logs](roles/runner.md#fixture.logs)).
- `executor.scenario` is given a scenario's world and answers what its executors did there ([scenario.row](roles/runner.md#scenario.row)).

## Contents

- [access.cedar](#access.cedar)
- [access.grants](#access.grants)
- [access.openfga](#access.openfga)
- [access.static](#access.static)
- [blobs.listed](#blobs.listed)
- [blobs.name](#blobs.name)
- [blobs.servedRange](#blobs.servedRange)
- [clock.instant](#clock.instant)
- [codec.cbor.decode](#codec.cbor.decode)
- [codec.cbor.encode](#codec.cbor.encode)
- [codec.json.decode](#codec.json.decode)
- [codec.round-trip](#codec.round-trip)
- [director.commands](#director.commands)
- [director.registry](#director.registry)
- [durable.read](#durable.read)
- [durable.run](#durable.run)
- [durable.step-name](#durable.step-name)
- [event.issues](#event.issues)
- [event.kind](#event.kind)
- [event.parse](#event.parse)
- [http.bytes](#http.bytes)
- [http.failure](#http.failure)
- [http.problem](#http.problem)
- [hub.claim-advice](#hub.claim-advice)
- [hub.executor-door](#hub.executor-door)
- [hub.keepalive](#hub.keepalive)
- [inference.anthropic](#inference.anthropic)
- [inference.openai](#inference.openai)
- [inference.provider-failure](#inference.provider-failure)
- [input.accept](#input.accept)
- [input.answer](#input.answer)
- [input.cancel](#input.cancel)
- [input.parse](#input.parse)
- [integrity.chain-content](#integrity.chain-content)
- [integrity.door](#integrity.door)
- [integrity.seal](#integrity.seal)
- [integrity.sha256](#integrity.sha256)
- [integrity.verify-log](#integrity.verify-log)
- [kit.fetch-json](#kit.fetch-json)
- [kit.inference-routed](#kit.inference-routed)
- [kit.retry-after](#kit.retry-after)
- [kit.sse-data](#kit.sse-data)
- [kit.tool-name](#kit.tool-name)
- [log.append-verdict](#log.append-verdict)
- [log.parse-append](#log.parse-append)
- [messaging.http.receive](#messaging.http.receive)
- [messaging.http.send](#messaging.http.send)
- [messaging.mail.receive](#messaging.mail.receive)
- [module.read](#module.read)
- [module.schema](#module.schema)
- [name.judge](#name.judge)
- [name.match](#name.match)
- [name.message](#name.message)
- [name.word](#name.word)
- [node.delete-run](#node.delete-run)
- [node.duties](#node.duties)
- [node.erase-run](#node.erase-run)
- [node.erase-unnamed](#node.erase-unnamed)
- [node.erase-values](#node.erase-values)
- [node.first-append](#node.first-append)
- [node.fork-cut](#node.fork-cut)
- [node.input](#node.input)
- [node.push-plan](#node.push-plan)
- [node.unserved](#node.unserved)
- [party.answer](#party.answer)
- [party.check-answer](#party.check-answer)
- [party.check-request](#party.check-request)
- [party.door](#party.door)
- [party.id](#party.id)
- [party.request](#party.request)
- [party.request-id](#party.request-id)
- [port.context](#port.context)
- [port.envelope-hash](#port.envelope-hash)
- [port.hydrate](#port.hydrate)
- [port.redact](#port.redact)
- [port.transient](#port.transient)
- [protocol.constants](#protocol.constants)
- [protocol.operations](#protocol.operations)
- [protocol.route](#protocol.route)
- [reading.fill](#reading.fill)
- [run.apply-decision](#run.apply-decision)
- [run.fold](#run.fold)
- [run.read](#run.read)
- [run.reader](#run.reader)
- [run.report](#run.report)
- [run.settled](#run.settled)
- [run.text-of](#run.text-of)
- [run.transition](#run.transition)
- [runner.scenario](#runner.scenario)
- [sdk.agent.decide](#sdk.agent.decide)
- [sdk.agent.define](#sdk.agent.define)
- [sdk.agent.show](#sdk.agent.show)
- [sdk.wasm.call](#sdk.wasm.call)
- [sdk.wasm.meter](#sdk.wasm.meter)
- [sdk.workflow.decide](#sdk.workflow.decide)
- [sdk.workflow.function](#sdk.workflow.function)
- [sdk.workflow.load](#sdk.workflow.load)
- [sdk.workflow.run](#sdk.workflow.run)
- [shape.parse](#shape.parse)
- [transport.endpoint](#transport.endpoint)
- [transport.endpoint-message](#transport.endpoint-message)
- [transport.frame](#transport.frame)
- [transport.token](#transport.token)
- [value.held](#value.held)
- [value.positions](#value.positions)
- [value.ref](#value.ref)
- [value.ref-of](#value.ref-of)
- [value.size](#value.size)
- [value.too-large](#value.too-large)

## The subjects

<a id="access.cedar"></a>

### `access.cedar`

Rows: `adapters/access-cedar.jsonl`. Schema: `schemas/access-decision.schema.json`.

a policy as the adapter takes it, a request and the run's principal, and the decision.
access.static and access.grants take their rules as the adapter does; access.cedar takes policies and the entity types its three words become. `request` is the port's input, `principal` the run's, `now` the clock an expiry or a time window is read against. The answer is the port's output, or its failure by code.

<a id="access.grants"></a>

### `access.grants`

Rows: `adapters/access-grants.jsonl`. Schema: `schemas/access-decision.schema.json`.

a policy as the adapter takes it, a request and the run's principal, and the decision.
access.static and access.grants take their rules as the adapter does; access.cedar takes policies and the entity types its three words become. `request` is the port's input, `principal` the run's, `now` the clock an expiry or a time window is read against. The answer is the port's output, or its failure by code.

<a id="access.openfga"></a>

### `access.openfga`

Rows: `providers/openfga/check.jsonl`. Schema: `schemas/transcript.schema.json`.

A provider transcript (providers/**): one port call, the requests an adapter of that provider must send for it, the provider's answers, and the port's answer.
Replayed in order: each request the adapter sends is matched with the next exchange's expectRequest (method and url exactly; headers and body as subset, $exact pinning a whole body) and answered with its respond, the body in 7-byte pieces. A request beyond the exchange, an exchange never requested, a media read or delta not as expected, or a secret quoted in the answer fails the row. Every {{name}} in a string stands for the secret minted for name, so no file holds a key. Streams are their events, never their timing.

<a id="access.static"></a>

### `access.static`

Rows: `adapters/access-static.jsonl`. Schema: `schemas/access-decision.schema.json`.

a policy as the adapter takes it, a request and the run's principal, and the decision.
access.static and access.grants take their rules as the adapter does; access.cedar takes policies and the entity types its three words become. `request` is the port's input, `principal` the run's, `now` the clock an expiry or a time window is read against. The answer is the port's output, or its failure by code.

<a id="blobs.listed"></a>

### `blobs.listed`

Rows: `blobs/listed.jsonl`. Schema: `schemas/blobs-listed.schema.json`.

an event with each descriptor it holds listed in its `blobs`.
The answer is the whole event: its `blobs` lists each descriptor its data holds that was not listed yet, by JSON pointer from `data`.

<a id="blobs.name"></a>

### `blobs.name`

Rows: `blobs/names.jsonl`. Schema: `schemas/blobs-names.schema.json`.

a blob's name and size from its salt and content.
`salt` is hex and `content` hex; the name is over the salt's bytes then the content's, and `size` counts the content alone.

<a id="blobs.servedRange"></a>

### `blobs.servedRange`

Rows: `blobs/ranges.jsonl`. Schema: `schemas/blobs-ranges.schema.json`.

the range served of a content of size, servedRange.
`size` is the content's length in bytes, `range` what a reader asked for. The answer is the part of the content served, never past its end.

<a id="clock.instant"></a>

### `clock.instant`

Rows: `clock/instants.jsonl`. Schema: `schemas/clock-instants.schema.json`.

the instant an IsoTime names, in milliseconds since the epoch, instantMs.
The answer is an integer.

<a id="codec.cbor.decode"></a>

### `codec.cbor.decode`

Rows: `codec/cbor.jsonl`. Schema: `schemas/codec-decode.schema.json`.

bytes as hex, decoded as JCS reads it, or the codec's fault.
The answer is `{ jcs }`, the decoded value written as JCS, or the fault's code.

<a id="codec.cbor.encode"></a>

### `codec.cbor.encode`

Rows: `codec/cbor-encoded.jsonl`. Schema: `schemas/codec-encode.schema.json`.

a value of the model and its one CBOR encoding.
`given` is the value itself. The answer is `{ hex }`, the only encoding allowed.

<a id="codec.json.decode"></a>

### `codec.json.decode`

Rows: `codec/json.jsonl`. Schema: `schemas/codec-decode.schema.json`.

bytes as hex, decoded as JCS reads it, or the codec's fault.
The answer is `{ jcs }`, the decoded value written as JCS, or the fault's code.

<a id="codec.round-trip"></a>

### `codec.round-trip`

Rows: `codec/values.jsonl`. Schema: `schemas/codec-values.schema.json`.

a value of the model and its JCS after a round trip through each codec.
`given` is the value itself: encode it and decode it in the JSON codec and in the CBOR codec, and answer the JCS of what comes back, which must be the same from both.

<a id="director.commands"></a>

### `director.commands`

Rows: `modules/commands.jsonl`. Schema: `schemas/modules-commands.schema.json`.

why a list of commands is refused of a director carrying the modules named, or `accepted`.
`modules` names modules of `modules/registry.json`. The refusal is `{ why }`, a sentence, never compared unless a row says so.

<a id="director.registry"></a>

### `director.registry`

Rows: `directors/registry.jsonl`. Schema: `schemas/directors-registry.schema.json`.

the director, by its hash, a registry gives for each ref and hash asked, or null.
The registry is built of `directors`, the current ones, and `previous`, older versions; a director names in `directors` those it carries. The answer is a list, one hash or null for each of `asks`, or `{ threw: true }` where no registry takes those directors.

<a id="durable.read"></a>

### `durable.read`

Rows: `durable/read.jsonl`. Schema: `schemas/durable-read.schema.json`. Requires `durable`.

what a reader without the function says of its run.
The log's envelopes are filled as in workflow-decide.schema.json, and it is folded as it is: whether each event could follow the last is not judged. The answer is where the run stands (r[durable.read.phase]), `problem` in a parked one and the `error` of durable:ended once there is one; `waiting`, `owed`, `unanswered`, `unread` and `doubted` are step ids. `{ unread: true }` alone is the answer where one of the module's events is absent (r[durable.read.unread.events]), and `refused` that of r[durable.read.refused].

<a id="durable.run"></a>

### `durable.run`

Rows: `durable/steps.jsonl`, `durable/order.jsonl`, `durable/retry.jsonl`, `durable/inputs.jsonl`, `durable/undo.jsonl`, `durable/stop.jsonl`, `durable/changed.jsonl`. Schema: `schemas/durable-run.schema.json`. Requires `durable`.

a durable function driven over a feed of causes: the log it writes, and what a reader says of it.
The function is `program`, run by an interpreter written with the implementation's own durable functions, as an author writes one; it exists for the rows alone. A block is a list of statements, run in order. `await` awaits a step: a selector stands where a value goes, `name` names the step, else it is named for its tool, its director, its `op` or its signal's name, `undoing-<step>` for `undo { step }`, and else by its key, `sleep` for `until`; `retry`, `timeoutMs`, `idempotent` and `undo`, its `outputAs` too, are asked for exactly as given; where one is absent the interpreter asks for none, whatever the SDK's default, and a number is given to the SDK as it stands, so that it can refuse it. An `undo` that is no `{ step }` of a step that asks for something else is passed to the SDK whole, every key as given, for the same reason: with none or several kinds, or of a kind no undo may have, with an `n`, an `undo` or any `outputAs`, it is the SDK's to refuse. `try` runs `catch` when a step or a `fail` in it failed or a step in it was refused (r[durable.step.refused]), `as` holding `{ code, message }`, null for one there is none of, and runs `finally` when it ends in any way, being let go included. `all` runs its blocks as the branches of a group and gives a list of their values in the order named; `each` does so for each item of a list; `most` bounds how many run at once. `race` runs its racers' blocks, begun in the order listed, and gives `{ winner, value }`. The first failure of a branch fails its group or race. `repeat` runs its block, then again until `until` holds; `if`, `set`, `return` and `fail` are what they say. A branch starts with a copy of the variables, and its value is what it returns, else null. A selector is `{ from: "a.b" }`, a path of the keys of objects into the variables (`input` is what the function was given) that gives null where it leads nowhere, into a list too, `{ literal }` or `{ object }`. The run is `run-1` of the director `durable-row`. Where there is a `log`, the run's log is that, its envelopes filled as in workflow-decide.schema.json and not judged, and nothing is decided before the first of `feed`. Else it begins with run.started (trigger `{ type: "manual", payload }`) and director.resolved (hash `h1`, the module `durable` 1 and then `modules`, the fixture's of modules/registry.json); the decision on `started` follows. Then each of `feed` is appended and decided on, as an executor does: an input whose id the log holds is dropped, an input that cannot follow the log is recorded in its place, `input.refused { inputId, kind, code: "invalid-transition", rule, message }` with no cause, and decides nothing, an outcome answers the intent named, a cancel ends in run.cancelled. `directors`, where there is one, is the list of the directors the function's code holds and may start, by name; where there is none the code holds no such list (r[durable.step.refused]). `deploy` puts `program` in the function's place under `hash`, with the `modules` and `directors` it gives, else with those of `given`; the next cause records it by director.resolved where the hash is another. An event's seq counts from 1, its id is e<seq> and its `at` is `clock` plus seq seconds. Every other event has to parse and to be a legal transition. The answer's `log` is every event from seq 3, or after the last of a `log` given, without its envelope but for `causationId`, each inline `json:` ref given as `{ json: value }` so that no order of keys matters; `read` is what `durable.read` answers of the whole log. The words of a message the engine makes are its own. The record of a step begun is as durable-step.schema.json has it; one a given `log` holds may hold more keys, and so may what is begun from it.

<a id="durable.step-name"></a>

### `durable.step-name`

Rows: `durable/names.jsonl`. Schema: `schemas/durable-name.schema.json`. Requires `durable`.

the step id a name gives.
The answer is the id of the first step so named (r[durable.step.name]).

<a id="event.issues"></a>

### `event.issues`

Rows: `parse/issues.jsonl`. Schema: `schemas/parse-issues.schema.json`.

why a value is no event: each issue a sentence naming the path it refuses, what it must be and what it was.
`given` is the value itself. The answer is a list of sentences, empty for an event. Their wording is free; a row compares the path, written as keys joined by `.` with a list item as `[0]` (`data.answer.content[0].source`), and the words for what was wanted and what was found.

<a id="event.kind"></a>

### `event.kind`

Rows: `parse/kinds.jsonl`. Schema: `schemas/parse-kinds.schema.json`.

the class an event's kind is of, its prefix naming every class but a decision.
The answer's `type` is `kernel`, `module` or `unknown`; `class` is what a known kind is, and a module's kind also gives `module` and `name`.

<a id="event.parse"></a>

### `event.parse`

Rows: `parse/refused.jsonl`, `parse/valid.jsonl`. Schema: `schemas/parse-refused.schema.json`, `schemas/parse-valid.schema.json`.

a value every reader refuses, by the first check that fails.
`given` is the value itself. The code is that of the first check to fail: the format, then the kind, then the kind's shape.

an event every reader accepts.
`given` is the event itself.

<a id="http.bytes"></a>

### `http.bytes`

Rows: `transport/head-and-bytes.jsonl`. Schema: `schemas/transport-head-and-bytes.schema.json`.

a head and the bytes after it as one HTTP body, and the two read apart again from chunks of `chunk` bytes, all as hex.
The answer is the one `body`, and the `head` and `rest` read back from it.

<a id="http.failure"></a>

### `http.failure`

Rows: `protocol/failures.jsonl`. Schema: `schemas/protocol-failures.schema.json`.

the Failure a refusal over HTTP is read back as.
`problem` is the body, absent when it is none. The answer is a Failure.

<a id="http.problem"></a>

### `http.problem`

Rows: `protocol/problems.jsonl`. Schema: `schemas/protocol-problems.schema.json`.

how a node procedure's Failure is answered over HTTP.
The answer is the HTTP `status` and the `body`.

<a id="hub.claim-advice"></a>

### `hub.claim-advice`

Rows: `hub/claim-advice.jsonl`. Schema: `schemas/hub-claim-advice.schema.json`. Requires `hub`.

what a hub's claims decide from the time they are asked at (holds and served), pure over the offers and claims heard and now, in milliseconds.
`fn` names the question. `isHeld`: is a run offered at `offeredAt` still held back? `offered`: the holds after `runIds` are offered now, `at` being those before, by run id. `holdEndsInMs`: how long until the first of the holds `at` ends, null for none. `servesRun`: would one of the claims `heard` serve `run`, the hub having started at `since`?

<a id="hub.executor-door"></a>

### `hub.executor-door`

Rows: `hub/executor-access.jsonl`. Schema: `schemas/executor-access.schema.json`.

the executor door's verdict on a call.
`credential` is the executor's, `call` the operation and its body, `facts` what the hub knows of the run (its start, head and live lease). `during` is what changed while an admitted call waited: the call is judged first on `facts` and, if admitted, again on `during`. The answer is `accepted` or the refusal's code.

<a id="hub.keepalive"></a>

### `hub.keepalive`

Rows: `hub/keepalive.jsonl`. Schema: `schemas/hub-keepalive.schema.json`. Requires `hub`.

whether a stream quiet since `since` owes a keepalive at `now`, and when the next is owed, in milliseconds.
The answer is `{ due, at }`.

<a id="inference.anthropic"></a>

### `inference.anthropic`

Rows: `providers/anthropic/request.jsonl`, `providers/anthropic/stream.jsonl`. Schema: `schemas/transcript.schema.json`.

A provider transcript (providers/**): one port call, the requests an adapter of that provider must send for it, the provider's answers, and the port's answer.
Replayed in order: each request the adapter sends is matched with the next exchange's expectRequest (method and url exactly; headers and body as subset, $exact pinning a whole body) and answered with its respond, the body in 7-byte pieces. A request beyond the exchange, an exchange never requested, a media read or delta not as expected, or a secret quoted in the answer fails the row. Every {{name}} in a string stands for the secret minted for name, so no file holds a key. Streams are their events, never their timing.

<a id="inference.openai"></a>

### `inference.openai`

Rows: `providers/openai/request.jsonl`, `providers/openai/stream.jsonl`. Schema: `schemas/transcript.schema.json`.

A provider transcript (providers/**): one port call, the requests an adapter of that provider must send for it, the provider's answers, and the port's answer.
Replayed in order: each request the adapter sends is matched with the next exchange's expectRequest (method and url exactly; headers and body as subset, $exact pinning a whole body) and answered with its respond, the body in 7-byte pieces. A request beyond the exchange, an exchange never requested, a media read or delta not as expected, or a secret quoted in the answer fails the row. Every {{name}} in a string stands for the secret minted for name, so no file holds a key. Streams are their events, never their timing.

<a id="inference.provider-failure"></a>

### `inference.provider-failure`

Rows: `providers/inference/failures.jsonl`. Schema: `schemas/provider-failure.schema.json`.

how a provider's answer to any well-formed request fails inference.complete.
The request is one user turn under a minted key ({{key}} in a respond stands for it); only the provider's answer differs from row to row.

<a id="input.accept"></a>

### `input.accept`

Rows: `inputs/accept.jsonl`. Schema: `schemas/inputs-accept.schema.json`.

whether a node may push an input to a run, acceptInput.
A run is `{ log?, length?, events }`: the first `length` events of the golden log `golden/<log>.jsonl`, then `events`; The answer is `{ input }`, the input as pushed, or the refusal's code.

<a id="input.answer"></a>

### `input.answer`

Rows: `inputs/answer.jsonl`. Schema: `schemas/inputs-answer.schema.json`.

the input.answer for an answer to a gate of a run, answerInput.
A run is `{ log?, length?, events }`: the first `length` events of the golden log `golden/<log>.jsonl`, then `events`; `inputId` is the id the input is to carry. The answer is `{ input }` or the refusal's code.

<a id="input.cancel"></a>

### `input.cancel`

Rows: `inputs/cancel.jsonl`. Schema: `schemas/inputs-cancel.schema.json`.

the operator's input.cancel for a reason, cancelInput.
A run is `{ log?, length?, events }`: the first `length` events of the golden log `golden/<log>.jsonl`, then `events`; `inputId` is the id the input is to carry and `principal` the operator. The answer is `{ input }` or the refusal's code.

<a id="input.parse"></a>

### `input.parse`

Rows: `parse/inputs.jsonl`. Schema: `schemas/parse-inputs.schema.json`.

whether parseNewInput takes a value as a NewInput.
The answer is `accepted` or the code `shape`.

<a id="integrity.chain-content"></a>

### `integrity.chain-content`

Rows: `integrity/chain-content.jsonl`. Schema: `schemas/integrity-chain-content.schema.json`.

what a chain covers of an event, chainContent.
The answer is the event as the scheme is given it to link: what is absent from the answer is not covered.

<a id="integrity.door"></a>

### `integrity.door`

Rows: `integrity/door.jsonl`. Schema: `schemas/integrity-door.schema.json`.

what the node's door in front of its log store asks of the store, and answers, under the conformance scheme fnv1a64.
requests: the appends the door is asked for, one after another; store: what the store answers each call the door makes, in turn, a read's events or an append's result, or rejects, as it does a malformed append. asked: the calls the door made of the store, in order, a read by its run and first seq, an append whole; answers: what the door answered each request.

<a id="integrity.seal"></a>

### `integrity.seal`

Rows: `integrity/seal.jsonl`. Schema: `schemas/integrity-seal.schema.json`.

events as a writer seals them after a head, under the conformance scheme fnv1a64.
`head` is the stored event before the first of `events`, absent for a run's first append. The answer is `events` sealed, in order.

<a id="integrity.sha256"></a>

### `integrity.sha256`

Rows: `integrity/sha256.jsonl`. Schema: `schemas/integrity-sha256.schema.json`.

the sha256 scheme's bytes, links, seals and verdicts as values.
bytes: an event's bytes as UTF-8 text; link: an event's link; seal: a log's first events sealed, each one's prev, own link and, given a signingKey, proof; verify: whether stored events continue from no head, and the index where not (its reason is words, never compared), proofs checked when crypto is true; verifyLog: a whole log judged by a reader of this scheme, of the trusted keys alone when given, and the seq where refused.

<a id="integrity.verify-log"></a>

### `integrity.verify-log`

Rows: `integrity/verify-log.jsonl`. Schema: `schemas/integrity-verify-log.schema.json`.

a whole log judged by a reader of the schemes given and, when given, only trusted keys, verifyLog; a refusal by the seq it names.
The events are as stored and unchecked: some are no valid event at all, and a verifier must not parse them first or it refuses at the wrong place. The answer has a signer a log event, null for an event with no proof, or `ok: false` and the seq refused.

<a id="kit.fetch-json"></a>

### `kit.fetch-json`

Rows: `adapters/kit-rest.jsonl`. Schema: `schemas/transcript.schema.json`.

A provider transcript (providers/**): one port call, the requests an adapter of that provider must send for it, the provider's answers, and the port's answer.
Replayed in order: each request the adapter sends is matched with the next exchange's expectRequest (method and url exactly; headers and body as subset, $exact pinning a whole body) and answered with its respond, the body in 7-byte pieces. A request beyond the exchange, an exchange never requested, a media read or delta not as expected, or a secret quoted in the answer fails the row. Every {{name}} in a string stands for the secret minted for name, so no file holds a key. Streams are their events, never their timing.

<a id="kit.inference-routed"></a>

### `kit.inference-routed`

Rows: `adapters/kit-routed.jsonl`. Schema: `schemas/kit-routed.schema.json`.

which of a node's inference adapters answers a request, kit.inference-routed.
Each adapter's reply is its name and the model it was asked for.

<a id="kit.retry-after"></a>

### `kit.retry-after`

Rows: `adapters/kit-retry-after.jsonl`. Schema: `schemas/kit-helpers.schema.json`.

the adapter kit's pure helpers.
kit.sse-data: the data payloads of an event stream read piece bytes at a time; kit.tool-name: a tool name encoded for a wire of at most max characters, or decoded; kit.retry-after: a Retry-After header in milliseconds from now (ms since the epoch), null when absent or unreadable.

<a id="kit.sse-data"></a>

### `kit.sse-data`

Rows: `adapters/kit-sse.jsonl`. Schema: `schemas/kit-helpers.schema.json`.

the adapter kit's pure helpers.
kit.sse-data: the data payloads of an event stream read piece bytes at a time; kit.tool-name: a tool name encoded for a wire of at most max characters, or decoded; kit.retry-after: a Retry-After header in milliseconds from now (ms since the epoch), null when absent or unreadable.

<a id="kit.tool-name"></a>

### `kit.tool-name`

Rows: `adapters/kit-tool-names.jsonl`. Schema: `schemas/kit-helpers.schema.json`.

the adapter kit's pure helpers.
kit.sse-data: the data payloads of an event stream read piece bytes at a time; kit.tool-name: a tool name encoded for a wire of at most max characters, or decoded; kit.retry-after: a Retry-After header in milliseconds from now (ms since the epoch), null when absent or unreadable.

<a id="log.append-verdict"></a>

### `log.append-verdict`

Rows: `log/append-verdict.jsonl`. Schema: `schemas/log-append-verdict.schema.json`.

what a store answers an append, or write, given the seqs of its ids it holds, its head and its current lease, appendVerdict.
`placed` is the seq of each of the request's event ids the store already holds, `head` the run's head, `current` the greatest lease accepted for it (absent, none). The answer is `write`, the result to give without writing, or the refusal's code.

<a id="log.parse-append"></a>

### `log.parse-append`

Rows: `parse/appends.jsonl`. Schema: `schemas/parse-appends.schema.json`.

whether parseAppendRequest takes a value as an AppendRequest.
The answer is `accepted` or the code `shape`.

<a id="messaging.http.receive"></a>

### `messaging.http.receive`

Rows: `adapters/messaging-http-receive.jsonl`. Schema: `schemas/messaging-receive.schema.json`.

a request messaging-http's receive is given, and what it answers, pushes and puts.
inbox: how the inbox answers every push (taken when absent); routes: resolveRun as a table, the run of the first recipient it lists. The answer's error is the Problem's code, only where it passes on the inbox's refusal; held is the bytes each pushed attachment names, read back from the run.

<a id="messaging.http.send"></a>

### `messaging.http.send`

Rows: `providers/http-messaging/send.jsonl`. Schema: `schemas/transcript.schema.json`.

A provider transcript (providers/**): one port call, the requests an adapter of that provider must send for it, the provider's answers, and the port's answer.
Replayed in order: each request the adapter sends is matched with the next exchange's expectRequest (method and url exactly; headers and body as subset, $exact pinning a whole body) and answered with its respond, the body in 7-byte pieces. A request beyond the exchange, an exchange never requested, a media read or delta not as expected, or a secret quoted in the answer fails the row. Every {{name}} in a string stands for the secret minted for name, so no file holds a key. Streams are their events, never their timing.

<a id="messaging.mail.receive"></a>

### `messaging.mail.receive`

Rows: `adapters/messaging-mail-receive.jsonl`. Schema: `schemas/messaging-mail-receive.schema.json`.

raw mail messaging-mail's receive is given, and what it pushes, or that it rejects.
routes: resolveRun as a table, the run of the first recipient it lists. A rejection is words alone, so the answer says only that it rejected.

<a id="module.read"></a>

### `module.read`

Rows: `modules/read.jsonl`. Schema: `schemas/modules-read.schema.json`.

what readRun answers of a log, holding modules named from the conformance registry.
A run is `{ log?, length?, events }`: the first `length` events of the golden log `golden/<log>.jsonl`, then `events`; `modules` names modules of `modules/registry.json` the reader holds. The answer is the kernel's `state`, each held module's state under the name the row gave it, and the module names found `unknown` and `absent`; `{ error }` where the log is refused; `{ threw: true }` where module code threw.

<a id="module.schema"></a>

### `module.schema`

Rows: `modules/schemas.jsonl`. Schema: `schemas/modules-schemas.schema.json`.

a module's shapes as data, for a reader in another language.
`module` names a module of `modules/registry.json`. The answer is its name, version, the versions it reads and the JSON Schema of each event, op and input.

<a id="name.judge"></a>

### `name.judge`

Rows: `names/refused.jsonl`, `names/valid.jsonl`. Schema: `schemas/names-grammar.schema.json`.

a name, pattern or word pattern accepted or refused with its reason.
`grammar` is `name`, `pattern` or `word pattern`. The answer is `accepted` or the refusal's code.

<a id="name.match"></a>

### `name.match`

Rows: `names/matches.jsonl`. Schema: `schemas/names-matches.schema.json`.

whether a pattern covers a name or an access word.
`grammar` says what `pattern` covers: a `name`, or an access `word`.

<a id="name.message"></a>

### `name.message`

Rows: `names/messages.jsonl`. Schema: `schemas/names-messages.schema.json`.

the sentence a refused name is refused with, the implementation's own words.
The answer is the sentence itself. A row says only what it must hold and what it must not (a secret the name quotes).

<a id="name.word"></a>

### `name.word`

Rows: `names/words.jsonl`. Schema: `schemas/names-words.schema.json`.

an access word read, or refused with its reason.
`given` is the word itself. The answer is its `kind`, `value` and, where it names one, `pool`.

<a id="node.delete-run"></a>

### `node.delete-run`

Rows: `verdicts/delete-run.jsonl`. Schema: `schemas/verdict-remove.schema.json`.

a removal verdict from the facts its driver read.
`lease` is what the lease store answered: `{ held: <lease> }`, `{ busy: true }` or `{ retired: true }`. A run is `{ log?, length?, events }`: the first `length` events of the golden log `golden/<log>.jsonl`, then `events`; it is absent for an id with no log. `head` is the head the node read, `queued` the inputs waiting, `values` what eraseValues is asked to erase, `principal` who asked. The answer is `refused` (the code), `before` (the store calls made ahead of the append), `append` (at what head, which events, and the code answered if the append is refused) and `reconcile` (the calls after it), each absent when there is none.

<a id="node.duties"></a>

### `node.duties`

Rows: `duties/node.jsonl`. Schema: `schemas/duties-node.schema.json`.

what a node owes a run, nodeDuties.
A run is `{ log?, length?, events }`: the first `length` events of the golden log `golden/<log>.jsonl`, then `events`; `runs` are the other runs the node can look up, by id. The answer is the children to start, the inputs to push and the inputs of the run to acknowledge.

<a id="node.erase-run"></a>

### `node.erase-run`

Rows: `verdicts/erase-run.jsonl`. Schema: `schemas/verdict-remove.schema.json`.

a removal verdict from the facts its driver read.
`lease` is what the lease store answered: `{ held: <lease> }`, `{ busy: true }` or `{ retired: true }`. A run is `{ log?, length?, events }`: the first `length` events of the golden log `golden/<log>.jsonl`, then `events`; it is absent for an id with no log. `head` is the head the node read, `queued` the inputs waiting, `values` what eraseValues is asked to erase, `principal` who asked. The answer is `refused` (the code), `before` (the store calls made ahead of the append), `append` (at what head, which events, and the code answered if the append is refused) and `reconcile` (the calls after it), each absent when there is none.

<a id="node.erase-unnamed"></a>

### `node.erase-unnamed`

Rows: `verdicts/erase-unnamed.jsonl`. Schema: `schemas/verdict-remove.schema.json`.

a removal verdict from the facts its driver read.
`lease` is what the lease store answered: `{ held: <lease> }`, `{ busy: true }` or `{ retired: true }`. A run is `{ log?, length?, events }`: the first `length` events of the golden log `golden/<log>.jsonl`, then `events`; it is absent for an id with no log. `head` is the head the node read, `queued` the inputs waiting, `values` what eraseValues is asked to erase, `principal` who asked. The answer is `refused` (the code), `before` (the store calls made ahead of the append), `append` (at what head, which events, and the code answered if the append is refused) and `reconcile` (the calls after it), each absent when there is none.

<a id="node.erase-values"></a>

### `node.erase-values`

Rows: `verdicts/erase-values.jsonl`. Schema: `schemas/verdict-remove.schema.json`.

a removal verdict from the facts its driver read.
`lease` is what the lease store answered: `{ held: <lease> }`, `{ busy: true }` or `{ retired: true }`. A run is `{ log?, length?, events }`: the first `length` events of the golden log `golden/<log>.jsonl`, then `events`; it is absent for an id with no log. `head` is the head the node read, `queued` the inputs waiting, `values` what eraseValues is asked to erase, `principal` who asked. The answer is `refused` (the code), `before` (the store calls made ahead of the append), `append` (at what head, which events, and the code answered if the append is refused) and `reconcile` (the calls after it), each absent when there is none.

<a id="node.first-append"></a>

### `node.first-append`

Rows: `verdicts/first-append.jsonl`. Schema: `schemas/verdict-first-append.schema.json`.

a start's first append, from the lease's answer and its events.
`lease` is what the lease store answered: `{ held: <lease> }`, `{ busy: true }` or `{ retired: true }`. `fresh` is whether the run has no log; `first` the events made, or why none were (`too-large`, `blob-not-held`), absent where none could be; `fork` whether they are a fork's. The answer is what the caller is told, the append with each event by its id, and how the lease is released.

<a id="node.fork-cut"></a>

### `node.fork-cut`

Rows: `verdicts/fork-cut.jsonl`. Schema: `schemas/verdict-fork-cut.schema.json`.

whether a fork may copy the first `through` events of a run, given the sizes the node's blob store holds of the prefix's values.
A run is `{ log?, length?, events }`: the first `length` events of the golden log `golden/<log>.jsonl`, then `events`; `through` is the last seq to copy. `held` is the size the blob store holds of each value of the prefix, in the order its events name them, null for one it does not hold; absent, it holds none of them. The answer is `{ copied }`, how many events, or the refusal's code.

<a id="node.input"></a>

### `node.input`

Rows: `names/node-inputs.jsonl`. Schema: `schemas/names-node-inputs.schema.json`.

an input only a node pushes, by what it is for: timerInput, childEnded, childCancel.
`of` is `timer` (with `timerId`), `child-end` (with `childRunId` and `end`, how the child ended) or `child-cancel` (with `parentRunId`). The answer is the whole input, its id derived so that a second push is a repeat.

<a id="node.push-plan"></a>

### `node.push-plan`

Rows: `duties/push-plan.jsonl`. Schema: `schemas/duties-push-plan.schema.json`.

which owed pushes are pushed by `now` and when to look again, pushPlan.
`now` is in milliseconds since the epoch; absent, the node's inbox holds timed inputs back, so every input is pushed with its `notBefore`. Given, the inputs due by then are pushed without theirs, and `nextAt` is the earliest `notBefore` of the rest.

<a id="node.unserved"></a>

### `node.unserved`

Rows: `duties/unserved.jsonl`. Schema: `schemas/duties-unserved.schema.json`.

what a node settling a run appends and acks, unservedVerdict.
A run is `{ log?, length?, events }`: the first `length` events of the golden log `golden/<log>.jsonl`, then `events`; `seen` is what the node saw of it: `held` whether an executor holds its lease, `abandoned` and `waiting` how long its work and its inputs have waited, in milliseconds, and `inputs` those queued. In the answer each appended event is shown by its kind, the `inputId` it records and its failure `code`, since an end's message is the node's own sentence.

<a id="party.answer"></a>

### `party.answer`

Rows: `party/answer.jsonl`. Schema: `schemas/party-answer.schema.json`. Requires `party`.

a gate's answer as a party of the row's Ed25519 keys signs it, Ed25519 signatures being the same each time.
`keys` are the answering party's own key pairs, `to` the party that opened the gate, `gate` the id of its `gate.opened` event. The answer is the decision with its principal and signatures.

<a id="party.check-answer"></a>

### `party.check-answer`

Rows: `party/check-answer.jsonl`. Schema: `schemas/party-check-answer.schema.json`. Requires `party`.

whether a gate's answer is its principal's, to the gate the event `gate` opened, at the node `me`.
The answer is `{ ok: true }` or `{ ok: false, why }`.

<a id="party.check-request"></a>

### `party.check-request`

Rows: `party/check-request.jsonl`. Schema: `schemas/party-check-request.schema.json`. Requires `party`.

whether a start is a valid request from its principal to the reader `me`, at the time `at`.
A refusal's `why` is the implementation's words, matched only where a rule says what it names.

<a id="party.door"></a>

### `party.door`

Rows: `party/door.jsonl`. Schema: `schemas/party-door.schema.json`. Requires `party`.

whom a node's door, its `authenticate`, takes a POST for, or why it refuses.
table: the party ids the node deals with; versions: the hash each director ref starts under here; gates: the `gate.opened` event of each `<runId>/<gateId>`. A refusal is words, matched where a rule gives them.

<a id="party.id"></a>

### `party.id`

Rows: `party/id.jsonl`. Schema: `schemas/party-id.schema.json`. Requires `party`.

the party id of a card of tagged public keys.
The keys are in the order the party lists them.

<a id="party.request"></a>

### `party.request`

Rows: `party/request.jsonl`. Schema: `schemas/party-request.schema.json`. Requires `party`.

requests as a party of the row's Ed25519 keys makes them.
`keys` are the asking party's own key pairs and `asks` the requests, in order. The answer is each request's start.

<a id="party.request-id"></a>

### `party.request-id`

Rows: `party/request-id.jsonl`. Schema: `schemas/party-request-id.schema.json`. Requires `party`.

the id of the request a start carries.
`given` is the start's fields. The answer is the run id the request must be started under.

<a id="port.context"></a>

### `port.context`

Rows: `ports/context.jsonl`. Schema: `schemas/ports-context.schema.json`.

what a port is told of the run beside an intent, but its byte reader, portContext.
A run is `{ log?, length?, events }`: the first `length` events of the golden log `golden/<log>.jsonl`, then `events`; `intentId` is the intent about to be sent.

<a id="port.envelope-hash"></a>

### `port.envelope-hash`

Rows: `values/envelope-hashes.jsonl`. Schema: `schemas/values-envelope-hashes.schema.json`.

an envelope's hash, envelopeHash.
The answer is the hash itself.

<a id="port.hydrate"></a>

### `port.hydrate`

Rows: `ports/hydrate.jsonl`. Schema: `schemas/ports-hydrate.schema.json`.

what a port is sent for what an intent issued, given the run's state as of the intent and the envelopes held by hash, hydrateInput.
`issued` is the input as the intent recorded it, `envelopes` those the executor holds, by hash. A run is `{ log?, length?, events }`: the first `length` events of the golden log `golden/<log>.jsonl`, then `events`; it ends at the intent. The answer is `{ input }`, or the failure's code and whether it is `retryable`.

<a id="port.redact"></a>

### `port.redact`

Rows: `ports/redact.jsonl`. Schema: `schemas/ports-redact.schema.json`.

what of a port's output the log records, redactOutcome.
The answer is the output with what the log must not hold left out.

<a id="port.transient"></a>

### `port.transient`

Rows: `ports/transient.jsonl`. Schema: `schemas/ports-transient.schema.json`.

what an executor keeps beside the log of a port's output, transientOf.
The answer is `envelopes`, a list of `[hash, envelope]`.

<a id="protocol.constants"></a>

### `protocol.constants`

Rows: `protocol/constants.jsonl`. Schema: `schemas/protocol-constants.schema.json`.

the numbers and lists the protocol fixes.
`given` is empty.

<a id="protocol.operations"></a>

### `protocol.operations`

Rows: `protocol/operations.jsonl`. Schema: `schemas/protocol-operations.schema.json`.

every operation of a store and of work: who calls it, and how it is carried.
`given` is empty. `caller` is who calls the operation and `kind` how it is carried.

<a id="protocol.route"></a>

### `protocol.route`

Rows: `protocol/routes.jsonl`. Schema: `schemas/protocol-routes.schema.json`.

the path an executor's operation is called at over HTTP.
The answer is the path.

<a id="reading.fill"></a>

### `reading.fill`

Rows: `reads/fill.jsonl`. Schema: `schemas/reads-fill.schema.json`.

stored events filled from the blobs held, each its stored form, a 16 byte salt then the value's JSON, as hex by its name.
`blobs` holds each blob's stored form, hex by name. The answer is the filled `events` and the values found `absent`, or `{ threw: true }` where a blob does not hash to its name.

<a id="run.apply-decision"></a>

### `run.apply-decision`

Rows: `reads/apply-decision.jsonl`. Schema: `schemas/reads-apply-decision.schema.json`.

the state with a decision draft folded on as the next event, applyDecision.
A run is `{ log?, length?, events }`: the first `length` events of the golden log `golden/<log>.jsonl`, then `events`; The answer is the whole state.

<a id="run.fold"></a>

### `run.fold`

Rows: `reads/fold.jsonl`. Schema: `schemas/reads-fold.schema.json`.

a run's state, or the views named, after its log, folded whole or onto the state of its first `from` events, runState.fold.
A run is `{ log?, length?, events }`: the first `length` events of the golden log `golden/<log>.jsonl`, then `events`; `from` folds that many events first and the rest onto that state, which must come to the same. `views` picks the parts of the state answered; absent, the whole of it. A set is a list of its members in order, a map an object, and a value the state does not have is absent.

<a id="run.read"></a>

### `run.read`

Rows: `reads/read-run.jsonl`. Schema: `schemas/reads-read-run.schema.json`.

what readRun refuses of a log as written, before it folds it.
The events are as stored and unchecked. The answer is `read`, or `{ error }`: here the message is compared too, as a person acts on it.

<a id="run.reader"></a>

### `run.reader`

Rows: `reads/readers.jsonl`. Schema: `schemas/reads-readers.schema.json`.

one reader over a run's state, its log or its tree; null where the reader answers nothing.
A run is `{ log?, length?, events }`: the first `length` events of the golden log `golden/<log>.jsonl`, then `events`; `tree` is the run's descendants' logs, the run itself being the tree's first. `reader` is `answers` (each gate's answer), `childrenToLookUp` (the ids of the children not known to have ended), `isTerminal`, `lastReply` (the words of the last assistant turn), `openGates` (over the tree), `parentOf`, `spawnOrder` (the children as spawned), `toolResults`, `totalUsage` (the run's own) or `treeUsage` (with its ended children's).

<a id="run.report"></a>

### `run.report`

Rows: `reads/report.jsonl`. Schema: `schemas/reads-report.schema.json`.

a run's report within its tree, without its state, and whether it settles, runReport and isSettled.
A run is `{ log?, length?, events }`: the first `length` events of the golden log `golden/<log>.jsonl`, then `events`; `tree` is the run's descendants' logs, the run itself being the tree's first; `queued` is whether an input waits in its inbox. `settled` is whether a node's run returns with this report.

<a id="run.settled"></a>

### `run.settled`

Rows: `reads/settled.jsonl`. Schema: `schemas/reads-settled.schema.json`.

whether a node's run returns with a report, isSettled.
The answer is a boolean.

<a id="run.text-of"></a>

### `run.text-of`

Rows: `reads/text-of.jsonl`. Schema: `schemas/reads-text-of.schema.json`.

the words a person reads of a turn, blocks or a result, textOf.
`given` is the turn, the list of blocks or the result itself; a result that is neither text nor blocks is answered as JSON.

<a id="run.transition"></a>

### `run.transition`

Rows: `transitions/accepted.jsonl`, `transitions/refused.jsonl`. Schema: `schemas/transitions.schema.json`.

a golden prefix and events, every one accepted but the last; the state after it, or its refusal.
A run is `{ log?, length?, events }`: the first `length` events of the golden log `golden/<log>.jsonl`, then `events`; every event but the last must be accepted. The answer is the whole state after the last, or its refusal's code.

<a id="runner.scenario"></a>

### `runner.scenario`

Rows: `runner/scenarios.jsonl`. Schema: `schemas/runner-scenarios.schema.json`. Requires `runner`.

what the runner of executor scenarios makes of a scripted executor.
`scenario` is a scenario as `scenario.schema.json` has it, and `acts` what each executor does in place of a real one: a list for each of its runs, each act an op of a port it was given or a use of its clock or ids. The answer is `passes`, `problems` (the rules of those the runner recorded), `differs` (the parts of `expect` that do not match), `saw` (what each act was answered) and `broken` (the rules a scenario that cannot run breaks).

<a id="sdk.agent.decide"></a>

### `sdk.agent.decide`

Rows: `agent/decide.jsonl`. Schema: `schemas/agent-decide.schema.json`. Requires `sdk`.

the commands an agent built from its description decides for a cause on the state its log folds to (with the modules it carries), or the code its description is refused with.
The log is folded as an executor folds it, with the modules the agent carries, and `decide` is asked once with `cause`. The answer is its commands in order.

<a id="sdk.agent.define"></a>

### `sdk.agent.define`

Rows: `agent/define.jsonl`. Schema: `schemas/agent-define.schema.json`. Requires `sdk`.

whether an agent's description defines an agent (its ref) or the code defineAgent refuses it with.
The answer is `{ defined: <ref> }` or the refusal's code.

<a id="sdk.agent.show"></a>

### `sdk.agent.show`

Rows: `agent/show.jsonl`. Schema: `schemas/agent-show.schema.json`. Requires `sdk`.

what the model is shown of an inbound message: text, or text and media blocks.
The answer is a string where the message is text alone, else the list of blocks.

<a id="sdk.wasm.call"></a>

### `sdk.wasm.call`

Rows: `wasm/abi.jsonl`. Schema: `schemas/wasm-call.schema.json`. Requires `sdk`.

a library loaded under function ABI 1 and its functions called in turn, each with its arguments (one reaches the function as itself, several as a list, none as null): the functions it offers and each call's value, error or refusal, or the library's refusal.
Each call answers `{ ok }`, `{ error }` where the function answered one, or the refusal's code with what the library `said`.

<a id="sdk.wasm.meter"></a>

### `sdk.wasm.meter`

Rows: `wasm/fuel.jsonl`. Schema: `schemas/wasm-meter.schema.json`. Requires `sdk`.

a library metered under function ABI 1 and called as the host calls it, handed its input's JSON text exactly (or, direct, its export called with no arguments), each call's answer or trap (`trap: <trap_message>`) and the fuel it spent; with shipped, also what the library as shipped answered and the fuel a second metered call spent.
`memory` is the memory the library imports. `shipped` calls the library unmetered too, and metered a second time: `again` is that fuel, which must be the same. The import `now` answers 1.

<a id="sdk.workflow.decide"></a>

### `sdk.workflow.decide`

Rows: `workflow/decide/changed.jsonl`, `workflow/decide/children.jsonl`, `workflow/decide/flow.jsonl`, `workflow/decide/loop.jsonl`, `workflow/decide/map.jsonl`, `workflow/decide/never.jsonl`, `workflow/decide/order.jsonl`, `workflow/decide/reads.jsonl`, `workflow/decide/skip.jsonl`, `workflow/decide/steps.jsonl`, `workflow/decide/time.jsonl`, `workflow/decide/modules.jsonl`. Schema: `schemas/workflow-decide.schema.json`. Requires `sdk`.

what a stored workflow decides on a log and a cause.
The log's events lack the envelope, which is filled in: ids count `e1`, `e2` and so on, and times start at `clock`. The answer is `commands`, in order, or the code the workflow is refused with.

<a id="sdk.workflow.function"></a>

### `sdk.workflow.function`

Rows: `workflow/functions.jsonl`. Schema: `schemas/workflow-functions.schema.json`. Requires `sdk`.

what a function stub answers its arguments.
The answer is `{ returns }`, `{ throws }`, or `{}` where the function answers nothing.

<a id="sdk.workflow.load"></a>

### `sdk.workflow.load`

Rows: `workflow/stored/define.jsonl`, `workflow/stored/load.jsonl`, `workflow/stored/presence.jsonl`, `workflow/stored/race.jsonl`. Schema: `schemas/workflow-load.schema.json`. Requires `sdk`.

a stored workflow loaded from its registry: its ref, or the code it is refused with.
The answer is `{ ref }` or the refusal's code.

<a id="sdk.workflow.run"></a>

### `sdk.workflow.run`

Rows: `workflow/run/children.jsonl`, `workflow/run/race.jsonl`, `workflow/run/retry.jsonl`. Schema: `schemas/workflow-run.schema.json`. Requires `sdk`.

a stored workflow's run driven over a feed of causes, as an executor drives it, and the log it writes.
The run starts with run.started (directorRef the workflow's id, trigger { type: manual, payload }) and director.resolved (directorHash h), and `started` is decided. Then each fed cause is appended and decided, every command appended under it (an issue as its intent, complete and fail as run.completed and run.failed), each event checked as a legal transition; nothing is decided once the run has ended. Envelopes as in workflow-decide.schema.json. The answer is the log from seq 3 on.

<a id="shape.parse"></a>

### `shape.parse`

Rows: `parse/shapes.jsonl`, `parse/wire-shapes.jsonl`. Schema: `schemas/parse-shapes.schema.json`.

whether an exported wire shape, by its name, takes a value, parse(shape, value).
`shape` is a definition of `packages/protocol/schema/protocol.schema.json` by its name under `$defs`. The answer is `accepted` or the code `shape`.

<a id="transport.endpoint"></a>

### `transport.endpoint`

Rows: `transport/endpoints.jsonl`. Schema: `schemas/transport-endpoints.schema.json`.

whether a client sends its credential to an endpoint.
`insecure`, `ca` and `pin` are the client's options. The answer is `accepted` or the refusal's code.

<a id="transport.endpoint-message"></a>

### `transport.endpoint-message`

Rows: `transport/endpoint-messages.jsonl`. Schema: `schemas/transport-endpoint-messages.schema.json`.

the sentence an endpoint is refused with.
The answer is the sentence itself. A row says only what it must hold and what it must not (a secret the endpoint quotes).

<a id="transport.frame"></a>

### `transport.frame`

Rows: `transport/frames.jsonl`. Schema: `schemas/transport-frames.schema.json`.

a WebSocket frame as hex, read, or refused malformed.
The answer is the frame with its `body` or `bytes` as hex. Encoding that answer must give `hex` again, as each frame has one encoding.

<a id="transport.token"></a>

### `transport.token`

Rows: `transport/tokens.jsonl`. Schema: `schemas/transport-tokens.schema.json`.

whether a string may be sent and taken as a bearer token.
`given` is the token itself. The answer is a boolean.

<a id="value.held"></a>

### `value.held`

Rows: `reads/held.jsonl`. Schema: `schemas/reads-held.schema.json`.

which values a run's state holds once its first `through` events are folded, heldValues.
A run is `{ log?, length?, events }`: the first `length` events of the golden log `golden/<log>.jsonl`, then `events`; `through` absent is every event. The answer is those of `values`, in their order, that the state still holds.

<a id="value.positions"></a>

### `value.positions`

Rows: `erasure/positions.jsonl`. Schema: `schemas/erasure-positions.schema.json`.

where a kind holds its values, as JSON pointers.
The answer is the pointers, from `data`, of the values that may leave the log or be erased.

<a id="value.ref"></a>

### `value.ref`

Rows: `values/refs.jsonl`. Schema: `schemas/values-refs.schema.json`.

what readRef reads of a ref and what refValue answers for it.
`read` is what the ref says, absent where it is not inline, `unread` whether that is so, and `value` what a reader shows for it: the ref itself when unread, nothing when there is no ref.

<a id="value.ref-of"></a>

### `value.ref-of`

Rows: `values/refs-made.jsonl`. Schema: `schemas/values-refs-made.schema.json`.

the ref a value travels inline as.
`given` is `{ text }` or `{ json }`. The answer is `{ ref }`.

<a id="value.size"></a>

### `value.size`

Rows: `blobs/sizes.jsonl`. Schema: `schemas/blobs-sizes.schema.json`.

a value's JCS, its UTF-8 size and whether it spills, from its raw JSON text.
`raw` is JSON text and not a value, since parsing it into a row would lose how a number was written. The answer is its JCS text, that text's UTF-8 length and whether a value of that size leaves the log.

<a id="value.too-large"></a>

### `value.too-large`

Rows: `values/too-large.jsonl`. Schema: `schemas/values-too-large.schema.json`.

whether an event is over the size one may be as stored.
`pad` makes the string at the pointer `pad.path` `pad.chars` characters long, so a row need not hold them. `over` is the size above which a node's values leave the log (absent, it has no blob store), and `room` the bytes kept for what is added later. The answer is `fits` or `{ tooLarge }`, a sentence.
