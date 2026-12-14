# Every role: payload

Generated from the rule records. Do not edit. Protocol 0.47.0.

## Contents

- [payload.slot](#payloadslot)
- [payload.define](#payloaddefine)
- [payload.read](#payloadread)
- [payload.kernel-unread](#payloadkernel-unread)

## payload.slot

<a id="payload.slot"></a>
**payload.slot** · MUST · unchecked — A slot the kernel types `unknown` (a gate's `request`, a signal's `payload`, `ToolResult.detail`) holds what its writer puts there.

## payload.define

<a id="payload.define"></a>
**payload.define** · MUST · types

Type: [`definePayload`](../../EXPORTS.md), [`Payload`](../../EXPORTS.md)

## payload.read

<a id="payload.read"></a>
**payload.read** · MUST · ts — `read(value)` returns the data when `value` is of that kind and its data fits `shape`, else `undefined`.

Why: so a reader tells the values apart without a cast.

## payload.kernel-unread

<a id="payload.kernel-unread"></a>
**payload.kernel-unread** · MUST · unchecked — The kernel never reads a payload.
