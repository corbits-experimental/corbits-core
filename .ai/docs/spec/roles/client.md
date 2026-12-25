# Role: client

Generated from the rule records. Do not edit. Protocol 0.49.1.

A client calls a node from outside: it starts runs, pushes inputs and reads views.

## Contents

- [hub](#hub)
- [op](#op)
- [director-version](#director-version)

## hub

<a id="hub.start.retry"></a>
**hub.start.retry** · MUST · rows — A client that names the `runId` can retry a start whose answer it never got: `POST /runs` answers 201, or 409 when the id already has a log (`r[run.start.requested.answers.exists]`).

## op

<a id="op.door.unsigned-client"></a>
**op.door.unsigned-client** · MAY · unchecked — A client that appends to runs no executor was given, as the conformance suites do, calls with a token allowed to, on a node that signs nothing.

## director-version

<a id="director-version.start-hash"></a>
**director-version.start-hash** · MAY · ts — A start may name a hash (`StartRequest.directorHash`, `start(ref, { hash })`) to begin on a version other than the current one.
