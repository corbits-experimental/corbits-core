# Every role: port

Generated from the rule records. Do not edit. Protocol 0.48.0.

## Contents

- [port.names](#portnames)
- [port.capabilities](#portcapabilities)

## port.names

<a id="port.names.closed"></a>
**port.names.closed** · MUST · unobservable — `PortName` is the closed set of [intent.port-names](../reference/protocol.md#intent.port-names); a new port is a protocol change.

## port.capabilities

<a id="port.capabilities"></a>
**port.capabilities** · MUST · unobservable — A port (port) is the interface of one capability: the log store, the lease and the inbox the executor runs on, the six driven ports a director's intents reach (`inference`, `tools`, `messaging`, `access`, `secrets`, `isolation`), `crypto` and `blobs`.
