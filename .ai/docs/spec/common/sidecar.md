# Every role: sidecar

Generated from the rule records. Do not edit. Protocol 0.48.0.

## Contents

- [sidecar.spec](#sidecarspec)
- [sidecar.wire](#sidecarwire)
- [sidecar.key](#sidecarkey)
- [sidecar.hello-first](#sidecarhello-first)
- [sidecar.deliver](#sidecardeliver)
- [sidecar.call](#sidecarcall)
- [sidecar.stop](#sidecarstop)
- [sidecar.ignores-unparsed](#sidecarignores-unparsed)
- [sidecar.material](#sidecarmaterial)
- [sidecar.command](#sidecarcommand)
- [sidecar.log](#sidecarlog)

## sidecar.spec

<a id="sidecar.spec"></a>
**sidecar.spec** · MUST · rows

Type: [`SidecarSpec`](../../EXPORTS.md)

Example `parse/wire-shapes.jsonl#sidecar-spec-whole`:

```json
{
  "given": {
    "shape": "SidecarSpec",
    "value": { "command": ["x"], "env": { "A": "b" }, "image": "i" }
  },
  "answer": "accepted"
}
```

## sidecar.wire

<a id="sidecar.wire"></a>
**sidecar.wire** · MUST · rows — The adapter and the sidecar talk over the sidecar's stdin and stdout, one JSON object per line (UTF-8, `\n`-terminated):

| direction          | message                                                                                            | meaning                                                                 |
| ------------------ | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| sidecar to adapter | `{ "type": "hello", "publicKey": string }`                                                         | sent once, at start: the sidecar's X25519 public key, in the key format |
| adapter to sidecar | `{ "type": "deliver", "envelope": string, "name": string }`                                        | open this envelope and hold its material under `name`                   |
| sidecar to adapter | `{ "type": "delivered", "envelopeHash": string }`                                                  | the envelope with this hash opened and its material is held             |
| sidecar to adapter | `{ "type": "refused", "envelopeHash": string, "message": string }`                                 | the envelope with this hash did not open                                |
| adapter to sidecar | `{ "type": "call", "id": string, "call": ToolCall, "grants": GrantRef[], "context": PortContext }` | run this tool call for the run and intent `context` names               |
| sidecar to adapter | `{ "type": "result", "id": string, "result": ToolResult }`                                         | the result of the call the adapter sent with this `id`                  |
| adapter to sidecar | `{ "type": "stop" }`                                                                               | discard all material and exit                                           |

## sidecar.key

<a id="sidecar.key"></a>
**sidecar.key** · MUST · unobservable — The sidecar generates its key pair at start, with a private key that never leaves it.

## sidecar.hello-first

<a id="sidecar.hello-first"></a>
**sidecar.hello-first** · MUST · rows — The sidecar says `hello` before anything else.

## sidecar.deliver

<a id="sidecar.deliver.open"></a>
**sidecar.deliver.open** · MUST · rows — For each `deliver` the sidecar computes the `envelopeHash`, opens the envelope with `aad` = its own public key, keeps the plaintext in memory under `name`, replacing what that name held, and answers `delivered`.

<a id="sidecar.deliver.not-env"></a>
**sidecar.deliver.not-env** · MUST · rows — The sidecar never keeps the plaintext in its environment.

Why: children inherit its environment.

<a id="sidecar.deliver.held"></a>
**sidecar.deliver.held** · MUST · rows — An envelope that `name` already holds is answered `delivered` without opening it again.

<a id="sidecar.deliver.refused"></a>
**sidecar.deliver.refused** · MUST · rows — An envelope that does not open is answered `refused`, leaving what `name` held.

## sidecar.call

<a id="sidecar.call.run"></a>
**sidecar.call.run** · MUST · rows — For each `call` the sidecar runs the call's tool, telling it the call's `context`, and answers `result` with the same `id`, under the rules of `tools.run`.

<a id="sidecar.call.unknown-tool"></a>
**sidecar.call.unknown-tool** · MUST · rows — A tool the sidecar does not run is a result with `isError: true` and `error.code = "not-found"`.

<a id="sidecar.call.concurrent"></a>
**sidecar.call.concurrent** · MAY · unchecked — Calls may run at once.

<a id="sidecar.call.id"></a>
**sidecar.call.id** · MUST · rows — `id`, which the adapter chooses, tells the results of calls apart.

## sidecar.stop

<a id="sidecar.stop"></a>
**sidecar.stop** · MUST · rows — On `stop`, or when its stdin closes, the sidecar discards what it holds and exits 0.

## sidecar.ignores-unparsed

<a id="sidecar.ignores-unparsed"></a>
**sidecar.ignores-unparsed** · MUST · rows — The sidecar ignores lines it cannot parse.

## sidecar.material

<a id="sidecar.material.by-name"></a>
**sidecar.material.by-name** · MUST · rows — The sidecar runs the tools, and they read the material by the name it was delivered under.

<a id="sidecar.material.only-tools"></a>
**sidecar.material.only-tools** · MUST · unobservable — Nothing else is ever handed the material, through an environment, a file or another process.

## sidecar.command

<a id="sidecar.command"></a>
**sidecar.command** · MUST · rows — A `command` in the spec is the sidecar itself: it speaks this protocol and runs the tools its author gave it.

## sidecar.log

<a id="sidecar.log.no-material"></a>
**sidecar.log.no-material** · MUST · rows — The log holds the handle, the envelope's hash and the name, never the material ([log.append.no-secrets](log.md#log.append.no-secrets)).
