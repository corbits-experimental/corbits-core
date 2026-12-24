// Media travels beside a run, never inside its log. `bytes(source,
// mediaType)` hands an image to the run where media goes: the run puts it
// in its blobs, and its events name it `{ blob, mediaType, size }`, so the
// log stays small however large the image. A model adapter reads the bytes
// when it is called; any other reader asks for a range of them and holds no
// more than that range.

import { agent, bytes, imageBlock, ofKind } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";
import { readAll } from "@corbits-experimental/core-protocol";

const looker = agent({ name: "looker", instructions: "Describe it." });
const photo = new Uint8Array(1_000_000).fill(0x80);
photo.set([0x89, 0x50, 0x4e, 0x47], 0);

await using app = testRuntime({ replies: ["A grey square."] });
const content = [imageBlock(bytes(photo, "image/png"))];
const run = await app.start(looker, { content });
console.log((await run.settled()).status); // "completed"

// The turn the model was shown names the image; the log never held it.
const [turn] = ofKind(await run.log(), "turn.appended");
const [image] = turn?.data.turn.content ?? [];
if (image?.type !== "image" || image.source.kind !== "blob") throw image;
const { mediaType, size } = image.source;
console.log({ mediaType, size }); // {"mediaType": "image/png", "size": 1000000}
const stored = await run.log({ stored: true });
console.log(JSON.stringify(stored).length < 10_000); // true

// The first four bytes, read without the rest.
const head = await run.bytes(image.source, { offset: 0, length: 4 });
console.log([...(await readAll(head))]); // [137, 80, 78, 71]
