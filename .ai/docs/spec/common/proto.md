# Every role: proto

Generated from the rule records. Do not edit. Protocol 0.47.1.

## Contents

- [proto.exports](#protoexports)
- [proto.log](#protolog)
- [proto.views](#protoviews)
- [proto.ports](#protoports)

## proto.exports

<a id="proto.exports.listed"></a>
**proto.exports.listed** · MUST · ts — The exports list, generated from the package, names every export.

<a id="proto.exports.described"></a>
**proto.exports.described** · MUST · unchecked — An export these documents do not describe is a bug in one of them.

## proto.log

<a id="proto.log.append-only"></a>
**proto.log.append-only** · MUST · unchecked — A run is an append-only log.

## proto.views

<a id="proto.views.projections"></a>
**proto.views.projections** · MUST · unchecked — Every other view of a run is a projection of the log.

## proto.ports

<a id="proto.ports.swappable"></a>
**proto.ports.swappable** · MUST · unchecked — Anything that conforms to a port is swappable.

<a id="proto.ports.change"></a>
**proto.ports.change** · MUST · unchecked — A port change is a protocol change and is reviewed as one.
