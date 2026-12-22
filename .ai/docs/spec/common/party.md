# Every role: party

Generated from the rule records. Do not edit. Protocol 0.48.0.

## Contents

- [party.id](#partyid)
- [party.key](#partykey)
- [party.card](#partycard)
- [party.new-keys](#partynew-keys)
- [party.rekey](#partyrekey)
- [party.same-party](#partysame-party)
- [party.principal](#partyprincipal)
- [party.labels](#partylabels)
- [party.salt](#partysalt)
- [party.request](#partyrequest)
- [party.answer](#partyanswer)
- [party.no-statement](#partyno-statement)

## party.id

<a id="party.id"></a>
**party.id** · MUST · rows — A party's id is `party-sha256-<64 lowercase hex>`, the SHA-256 of `JCS({ keys })`, `keys` the party's tagged public keys sorted.

## party.key

<a id="party.key.tag"></a>
**party.key.tag** · MUST · rows — A key's tag is `<alg>-<standard padded base64 of the raw public key>`, `alg` being `[a-z0-9]+` and naming one exact parameter set: `ed25519` (Ed25519) and `mldsa65` (pure ML-DSA-65, FIPS 204, empty context).

## party.card

<a id="party.card"></a>
**party.card** · MUST · rows — One party id is one card of keys.

<a id="party.card.all-sign"></a>
**party.card.all-sign** · MUST · rows — Every key on the card signs and every signature must hold.

Why: a hybrid card cannot be stripped to one half.

## party.new-keys

<a id="party.new-keys"></a>
**party.new-keys** · MUST · rows — New keys are a new party id.

## party.rekey

<a id="party.rekey"></a>
**party.rekey** · MUST · rows — A party changes keys by giving the node and the reader its new id as it gave the first.

## party.same-party

<a id="party.same-party"></a>
**party.same-party** · MUST · unobservable — That two ids are one party is the table's word, never the wire's: the log does not say it.

## party.principal

<a id="party.principal"></a>
**party.principal** · MUST · rows — The party id is the party's `principal`.

## party.labels

<a id="party.labels.reserved"></a>
**party.labels.reserved** · MUST · rows — The label prefix `id.` is reserved: `id.to` is the provider's party id, `id.input` is `sha256-` and the hex SHA-256 of `JCS` of the trigger's payload, and `id.until` is an `IsoTime` after which the request no longer holds.

<a id="party.labels.signed"></a>
**party.labels.signed** · MUST · rows — On a start with `sigs` every `id.` label is signed and no other is.

## party.salt

<a id="party.salt"></a>
**party.salt** · MUST · rows — A request's trigger payload is `{ salt, input }`, `salt` 16 random bytes in base64.

Why: Labels are never erased and reach every child and port call, so without the salt `id.input` would give away a short input after erasure removed it.

<a id="party.salt.erased"></a>
**party.salt.erased** · MUST · rows — The salt is in the payload, so erasure removes it too.

<a id="party.salt.director"></a>
**party.salt.director** · MUST · rows — The director of a party request is handed `{ salt, input }` as its trigger's payload.

## party.request

<a id="party.request.statement"></a>
**party.request.statement** · MUST · rows — A request is signed over the UTF-8 bytes of `"intx-party-request-1:" + JCS({ principal, directorRef, directorHash?, labels })`, `labels` the `id.` labels alone and `directorHash` the start's, present only when the party pins the director's version.

<a id="party.request.unpinned"></a>
**party.request.unpinned** · MUST · rows — Without `directorHash` the request is for whatever version the node runs.

<a id="party.request.id"></a>
**party.request.id** · MUST · rows — A request's id is `"req-"` and the first 40 hex of the SHA-256 of the bytes it is signed over.

## party.answer

<a id="party.answer.statement"></a>
**party.answer.statement** · MUST · rows — An answer is signed over `"intx-party-answer-1:" + JCS({ principal, to, gate, decision, reason? })`, `to` the node's party id and `gate` the id of the `gate.opened` event it answers.

<a id="party.answer.not-content"></a>
**party.answer.not-content** · MUST · rows — An answer's signature does not cover `content`, a payload position.

Why: `content` is a payload position.

## party.no-statement

<a id="party.no-statement"></a>
**party.no-statement** · MUST · unobservable — A signed cancel, message, signal or module input has no statement yet.
