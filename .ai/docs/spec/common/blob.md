# Every role: blob

Generated from the rule records. Do not edit. Protocol 0.49.0.

## Contents

- [blob.salt](#blobsalt)
- [blob.name](#blobname)
- [blob.size](#blobsize)
- [blob.bytes](#blobbytes)
- [blob.entry](#blobentry)

## blob.salt

<a id="blob.salt"></a>
**blob.salt** · MUST · rows — A blob is stored as 16 random bytes (`SALT_BYTES`) then its content, a spilled value's JCS or a writer's bytes.

Type: [`SALT_BYTES`](../../EXPORTS.md)

## blob.name

<a id="blob.name"></a>
**blob.name** · MUST · rows — A blob's name `BlobName` is `sha256-<hex>` of the stored bytes (`conformance/blobs/names.jsonl`).

Example `blobs/names.jsonl#an-empty-content-is-named-by-its-salt-alone-and-its-size-is`:

```json
{
  "given": { "salt": "0123456789abcdef0123456789abcdef", "content": "" },
  "answer": {
    "blob": "sha256-223e0a160af9da0a03e6dd2c4719c56f5d66a633cbe84e78aaa9f3735865522a",
    "size": 0
  }
}
```

Why: so a name says nothing of a content once its blob is gone, however short or guessable the content was.

## blob.size

<a id="blob.size"></a>
**blob.size** · MUST · rows — A blob's `size` is always the content's.

Example `blobs/names.jsonl#an-empty-content-is-named-by-its-salt-alone-and-its-size-is`:

```json
{
  "given": { "salt": "0123456789abcdef0123456789abcdef", "content": "" },
  "answer": {
    "blob": "sha256-223e0a160af9da0a03e6dd2c4719c56f5d66a633cbe84e78aaa9f3735865522a",
    "size": 0
  }
}
```

## blob.bytes

<a id="blob.bytes.never-in-event"></a>
**blob.bytes.never-in-event** · MUST · unobservable — Media and attachments never ride in an event, in any codec.

<a id="blob.bytes.descriptor"></a>
**blob.bytes.descriptor** · MUST · rows — At each position that holds media (an image, audio, video or document block's `source` of kind `"blob"`, a message's attachment) the value is a `BlobDescriptor`, naming bytes in the run's blobs.

Type: [`BlobDescriptor`](../../EXPORTS.md)

Example `parse/wire-shapes.jsonl#blob-descriptor-whole`:

```json
{
  "given": {
    "shape": "BlobDescriptor",
    "value": {
      "blob": "sha256-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "mediaType": "image/png",
      "size": 3
    }
  },
  "answer": "accepted"
}
```

<a id="blob.bytes.descriptor.fields"></a>
**blob.bytes.descriptor.fields** · MUST · rows — `mediaType` is a media type, `type/subtype`, and `size` the content's length.

Type: [`BlobDescriptor`](../../EXPORTS.md)

Example `parse/wire-shapes.jsonl#blob-descriptor-whole`:

```json
{
  "given": {
    "shape": "BlobDescriptor",
    "value": {
      "blob": "sha256-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "mediaType": "image/png",
      "size": 3
    }
  },
  "answer": "accepted"
}
```

<a id="blob.bytes.put-first"></a>
**blob.bytes.put-first** · MUST · rows — The node, the client or the runtime that takes the value puts the bytes into the run first (`withBytes(value, putInto(blobs, runId))`) and writes the descriptor the node answered, its size the bytes the node counted.

<a id="blob.bytes.never-filled"></a>
**blob.bytes.never-filled** · MUST · rows — The descriptor stays where it is: it is never filled back.

## blob.entry

<a id="blob.entry"></a>
**blob.entry** · MUST · rows — A spilled event lists each value it holds elsewhere in `blobs`, `BlobEntry = { path; blob; size; mediaType? }`: `path` is the position, `blob` the name, `size` the value's JCS bytes.

Type: [`BlobEntry`](../../EXPORTS.md)

Example `parse/wire-shapes.jsonl#blob-entry-whole`:

```json
{
  "given": {
    "shape": "BlobEntry",
    "value": {
      "path": "/data/payload",
      "blob": "sha256-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "size": 9,
      "mediaType": "image/png"
    }
  },
  "answer": "accepted"
}
```

<a id="blob.entry.bytes"></a>
**blob.entry.bytes** · MUST · rows

Type: [`BlobEntry`](../../EXPORTS.md)

Example `parse/wire-shapes.jsonl#blob-entry-whole`:

```json
{
  "given": {
    "shape": "BlobEntry",
    "value": {
      "path": "/data/payload",
      "blob": "sha256-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "size": 9,
      "mediaType": "image/png"
    }
  },
  "answer": "accepted"
}
```

<a id="blob.entry.empty"></a>
**blob.entry.empty** · MUST · rows — At a spilled value's `path` the event holds the empty value of the value's JSON type (`""`, `[]` or `{}`).

<a id="blob.entry.chain"></a>
**blob.entry.chain** · MUST · rows — The chain covers the event as stored, the reference and not the value, so deleting a blob changes no event.
