# Every role: port

Generated from the rule records. Do not edit. Protocol 0.47.0.

## Contents

- [port.clock](#portclock)
- [port.names](#portnames)
- [port.ports-record](#portports-record)
- [port.capabilities](#portcapabilities)

## port.clock

<a id="port.clock"></a>
**port.clock** · MUST · types

Type: [`Clock`](../../EXPORTS.md)

Why: tests can fix it.

## port.names

<a id="port.names.closed"></a>
**port.names.closed** · MUST · unchecked — `PortName` is the closed set of [intent.port-names](intent.md#intent.port-names); a new port is a protocol change.

## port.ports-record

<a id="port.ports-record"></a>
**port.ports-record** · MUST · types

Type: [`Ports`](../../EXPORTS.md)

## port.capabilities

<a id="port.capabilities"></a>
**port.capabilities** · MUST · ts — A port (port) is the interface of one capability: the log store, the lease and the inbox the executor runs on, the six driven ports a director's intents reach (`inference`, `tools`, `messaging`, `access`, `secrets`, `isolation`), `crypto` and `blobs`.
