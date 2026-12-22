# Every role: proto

Generated from the rule records. Do not edit. Protocol 0.48.0.

## Contents

- [proto.log](#protolog)
- [proto.views](#protoviews)
- [proto.ports](#protoports)

## proto.log

<a id="proto.log.append-only"></a>
**proto.log.append-only** · MUST · rows — A run is an append-only log.

## proto.views

<a id="proto.views.projections"></a>
**proto.views.projections** · MUST · unobservable — Every other view of a run is a projection of the log.

## proto.ports

<a id="proto.ports.swappable"></a>
**proto.ports.swappable** · MUST · unobservable — Anything that conforms to a port is swappable.

<a id="proto.ports.change"></a>
**proto.ports.change** · MUST · unobservable — A port change is a protocol change and is reviewed as one.
