# Every role: wire

Generated from the rule records. Do not edit. Protocol 0.48.0.

## Contents

- [wire.codec](#wirecodec)
- [wire.media](#wiremedia)
- [wire.transport](#wiretransport)
- [wire.http](#wirehttp)
- [wire.ws](#wirews)
- [wire.tls](#wiretls)
- [wire.token](#wiretoken)

## wire.codec

<a id="wire.codec.model"></a>
**wire.codec.model** · MUST · rows

| key        | when                                                         | answer               | example                                     |
| ---------- | ------------------------------------------------------------ | -------------------- | ------------------------------------------- |
| `literals` | `null`, `true` or `false`                                    | a value of the model | `codec/cbor.jsonl#false-true-null`          |
| `doubles`  | a finite double, `-0` read as `0`                            | a value of the model | `codec/cbor.jsonl#0-as-a-double-reads-as-0` |
| `strings`  | a string of Unicode scalar values, so with no lone surrogate | a value of the model | `codec/values.jsonl#an-empty-string`        |
| `arrays`   | an array                                                     | a value of the model | `codec/values.jsonl#an-empty-array`         |
| `objects`  | an object whose keys are unique strings                      | a value of the model | `codec/cbor.jsonl#a-key-proto-is-a-key`     |
| `depth`    | arrays and objects nested at most 64 deep                    | a value of the model | `codec/cbor.jsonl#64-arrays-deep`           |
| `no-bytes` | bytes: a blob's bytes travel beside the value, raw           | `not-in-model`       | `codec/cbor.jsonl#a-byte-string`            |

Example `codec/cbor.jsonl#0-as-a-double-reads-as-0`:

```json
{ "given": { "hex": "fb8000000000000000" }, "answer": { "jcs": "0" } }
```

<a id="wire.codec.round-trip"></a>
**wire.codec.round-trip** · MUST · rows — For every value `v` of the model, `jcs(decode(encode(v))) = jcs(v)`, JCS being the canonical JSON of [value.size.jcs](value.md#value.size.jcs).

Example `codec/values.jsonl#`:

```json
{}
```

<a id="wire.codec.decode.refuses"></a>
**wire.codec.decode.refuses** · MUST · rows

| key             | when                                                                                                                                                                                                                                                                                                   | answer          | example                                                            |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------- | ------------------------------------------------------------------ |
| `malformed`     | `decode` of bytes that are not the codec's at all (trailing bytes, a length past the end, text that is not UTF-8, a byte order mark before JSON)                                                                                                                                                       | `malformed`     | `codec/cbor.jsonl#an-indefinite-text-string-holding-a-byte-string` |
| `too-deep`      | `decode` of a value nested deeper than 64 arrays and objects                                                                                                                                                                                                                                           | `too-deep`      | `codec/cbor.jsonl#65-arrays-deep`                                  |
| `duplicate-key` | `decode` of an object with a duplicate key                                                                                                                                                                                                                                                             | `duplicate-key` | `codec/cbor.jsonl#a-duplicate-key`                                 |
| `not-in-model`  | `decode` of a value of the codec the model lacks (NaN, an infinity, a lone surrogate, a key that is not a string; in JSON a number too large for a double, `1e400`; in CBOR an integer no double holds exactly, a byte string, a tag, `undefined` and any simple value but `false`, `true` and `null`) | `not-in-model`  | `codec/cbor.jsonl#2-53-1-which-no-double-holds`                    |

Example `codec/cbor.jsonl#2-53-1-which-no-double-holds`:

```json
{
  "given": { "hex": "1b0020000000000001" },
  "answer": { "refused": { "code": "not-in-model" } }
}
```

<a id="wire.codec.json"></a>
**wire.codec.json** · MUST · rows — `jsonCodec`, `application/json`: RFC 8259 text in UTF-8, encoded as `JSON.stringify` does.

Example `codec/json.jsonl#an-object`:

```json
{
  "given": {
    "hex": "7b2261223a312c2262223a5b747275652c66616c73652c6e756c6c5d7d"
  },
  "answer": { "jcs": "{\"a\":1,\"b\":[true,false,null]}" }
}
```

<a id="wire.codec.cbor"></a>
**wire.codec.cbor** · MUST · rows — `cborCodec`, `application/cbor`: RFC 8949.

Example `codec/cbor.jsonl#0-in-its-shortest-form`:

```json
{ "given": { "hex": "00" }, "answer": { "jcs": "0" } }
```

<a id="wire.codec.cbor.decode.liberal"></a>
**wire.codec.cbor.decode.liberal** · MUST · rows — Decoding is liberal within the model: any integer width, half, single and double floats and indefinite lengths are read.

Example `codec/cbor.jsonl#cborcodec-decodes-24-written-in-one-byte`:

```json
{ "given": { "hex": "1818" }, "answer": { "jcs": "24" } }
```

## wire.media

<a id="wire.media.said"></a>
**wire.media.said** · MUST · rows — Every call says its codec's media type (an HTTP call in its `Content-Type`, a WebSocket call in its frame).

Example `transport/frames.jsonl#a-call-frame-says-its-body-s-media-type-and-carries-its`:

```json
{
  "given": {
    "hex": "01ffffffff0a696e626f782e70756c6c106170706c69636174696f6e2f63626f7200196578656375746f722d746f6b656e2d30313233343536373839a2636d6178016572756e4964627231"
  },
  "answer": {
    "type": "call",
    "id": 4294967295,
    "operation": "inbox.pull",
    "mediaType": "application/cbor",
    "token": "executor-token-0123456789",
    "body": "a2636d6178016572756e4964627231"
  }
}
```

## wire.transport

<a id="wire.transport.call"></a>
**wire.transport.call** · MUST · rows — The bodies are the codec's bytes.

Type: [`Call`](../../EXPORTS.md), [`Answer`](../../EXPORTS.md)

## wire.http

<a id="wire.http.call"></a>
**wire.http.call** · MUST · rows — A call is `POST <endpoint><routeOf(operation)>`, `routeOf` giving `/work/<op>` for `work`'s operations and `/ports/<port>/<op>` for a port's, with `Content-Type: <mediaType>`, `Authorization: Bearer <token>` and the body.

Type: [`routeOf`](../../EXPORTS.md)

Example `protocol/routes.jsonl#log-store-append`:

```json
{
  "given": { "operation": "log-store.append" },
  "answer": "/ports/log-store/append"
}
```

<a id="wire.http.answer"></a>
**wire.http.answer** · MUST · rows — The answer is the response's status, its `Content-Type` and its body.

<a id="wire.http.bytes"></a>
**wire.http.bytes** · MUST · rows

Type: [`HEAD_LENGTH`](../../EXPORTS.md), [`prefixed`](../../EXPORTS.md), [`headOff`](../../EXPORTS.md)

Example `protocol/constants.jsonl#format-1`:

```json
{
  "given": {},
  "answer": {
    "format": 1,
    "maxDepth": 64,
    "maxEventBytes": 262144,
    "maxBlobBytes": 67108864,
    "spillOverBytes": 16384,
    "viewNames": [
      "status",
      "steps",
      "conversation",
      "inFlight",
      "gates",
      "signals",
      "timers",
      "children",
      "messages",
      "usage",
      "isolation",
      "tools"
    ],
    "headLength": "corbits-head-length"
  }
}
```

<a id="wire.http.bytes.streams"></a>
**wire.http.bytes.streams** · MUST · unobservable — The request streams, so neither side holds a blob whole.

## wire.ws

<a id="wire.ws.frame"></a>
**wire.ws.frame** · MUST · rows — Each frame is one binary message, no subprotocol, no compression, a type byte, then the call's id as a big-endian u32, strings as a length and printable ASCII, the body the rest of the message:

```
call    0x01 id  op-length:u8 op  type-length:u8 type  token-length:u16 token  body
answer  0x02 id  status:u16  type-length:u8 type  body
cancel  0x03 id
data    0x04 id  bytes
```

Example `transport/frames.jsonl#a-call`:

```json
{
  "given": {
    "hex": "01000000010e6c6f672d73746f72652e68656164106170706c69636174696f6e2f6a736f6e000265787b2272756e4964223a227231227d"
  },
  "answer": {
    "type": "call",
    "id": 1,
    "operation": "log-store.head",
    "mediaType": "application/json",
    "token": "ex",
    "body": "7b2272756e4964223a227231227d"
  }
}
```

Why: the id pairs an answer with its call.

<a id="wire.ws.token"></a>
**wire.ws.token** · MUST · rows — A call frame carries the token, every call.

Example `transport/frames.jsonl#a-call-frame-says-its-body-s-media-type-and-carries-its`:

```json
{
  "given": {
    "hex": "01ffffffff0a696e626f782e70756c6c106170706c69636174696f6e2f63626f7200196578656375746f722d746f6b656e2d30313233343536373839a2636d6178016572756e4964627231"
  },
  "answer": {
    "type": "call",
    "id": 4294967295,
    "operation": "inbox.pull",
    "mediaType": "application/cbor",
    "token": "executor-token-0123456789",
    "body": "a2636d6178016572756e4964627231"
  }
}
```

<a id="wire.ws.bytes.head"></a>
**wire.ws.bytes.head** · MUST · rows — A bytes call's frame carries its head, and a bytes answer's frame its head; data frames under the same id follow with the bytes, as they stream.

Example `transport/frames.jsonl#a-call-of-blobs-put-its-body-the-put-s-head`:

```json
{
  "given": {
    "hex": "010000000509626c6f62732e707574106170706c69636174696f6e2f6a736f6e000265787b2272756e4964223a227231222c2273697a65223a337d"
  },
  "answer": {
    "type": "call",
    "id": 5,
    "operation": "blobs.put",
    "mediaType": "application/json",
    "token": "ex",
    "body": "7b2272756e4964223a227231222c2273697a65223a337d"
  }
}
```

<a id="wire.ws.bytes.frame-max"></a>
**wire.ws.bytes.frame-max** · MUST · rows — Each data frame is at most 64 KiB.

Why: so a reader with little room takes a whole blob a frame at a time.

<a id="wire.ws.bytes.end"></a>
**wire.ws.bytes.end** · MUST · rows — An empty data frame ends the bytes (`sendBytes`).

Example `transport/frames.jsonl#the-empty-data-frame-that-ends-a-blob-s-bytes`:

```json
{
  "given": { "hex": "0400000005" },
  "answer": { "type": "data", "id": 5, "bytes": "" }
}
```

<a id="wire.ws.bytes.backpressure"></a>
**wire.ws.bytes.backpressure** · MUST · unobservable — A sender sends the next data frame only once its socket holds no more than a frame unsent.

Why: so a slow reader holds it back rather than filling its buffer.

<a id="wire.ws.answer.no-body"></a>
**wire.ws.answer.no-body** · MUST · rows — An answer with no body has an empty type.

Example `transport/frames.jsonl#an-answer-with-no-body`:

```json
{
  "given": { "hex": "020000000200cc00" },
  "answer": {
    "type": "answer",
    "id": 2,
    "status": 204,
    "mediaType": "",
    "body": ""
  }
}
```

<a id="wire.ws.frame.vectors"></a>
**wire.ws.frame.vectors** · MUST · rows — `transport/frames.jsonl` pins frames as hex, data frames among them, and bytes that are none.

Example `transport/frames.jsonl#bytes-that-are-no-frame-are-refused-no-bytes-at-all`:

```json
{ "given": { "hex": "" }, "answer": { "refused": { "code": "malformed" } } }
```

## wire.tls

<a id="wire.tls.version"></a>
**wire.tls.version** · MUST · rows — A hop that is not loopback or in-process is TLS 1.2 or later.

## wire.token

<a id="wire.token.charset"></a>
**wire.token.charset** · MUST · rows — A bearer token is the RFC 6750 `b64token` charset (letters, digits and `-._~+/`, then any `=`).

Example `transport/tokens.jsonl#letters-digits-and-marks`:

```json
{ "given": "AZaz09-._~+/", "answer": true }
```

<a id="wire.token.entropy"></a>
**wire.token.entropy** · MUST · unobservable — A bearer token holds at least 128 bits of entropy.
