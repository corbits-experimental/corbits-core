import { expect, test } from "bun:test";
import {
  ContentBlock,
  directorRegistry,
  imageBlock,
  parseEvent,
  type Director,
} from "../index.ts";

const actor = {
  executorId: "hub",
  lease: 1,
};

function director(
  ref: string,
  hash = ref,
  directors: Director[] = [],
): Director {
  return { ref, hash, directors, decide: () => [] };
}

test("directorRegistry resolves every director a root may spawn [director.registry.resolves]", async () => {
  const leaf = director("leaf");
  const resolve = directorRegistry([
    director("root", "r", [director("mid", "m", [leaf])]),
  ]);
  expect(await resolve("leaf")).toBe(leaf);
  expect((await resolve("mid"))?.hash).toBe("m");
  expect(await resolve("unknown")).toBeUndefined();
});

test("`directorRegistry` throws when two hashes of one ref are among `directors` or what they reach [director-version.directors.one-hash]", () => {
  expect(() =>
    directorRegistry([director("a", "1"), director("a", "2")]),
  ).toThrow("two directors share ref a");
  expect(() =>
    directorRegistry([director("a", "1", [director("a", "2")])]),
  ).toThrow("two directors share ref a");
});

test("imageBlock builds an image block of bytes in the run's blobs [port.shape.image-block]", () => {
  const image = {
    blob: `sha256-${"a".repeat(64)}`,
    mediaType: "image/png",
    size: 3,
  };
  expect(ContentBlock(imageBlock(image))).toEqual({
    type: "image",
    source: { kind: "blob", ...image },
  });
});

const checkpoint = {
  v: 1,
  runId: "run-1",
  seq: 3,
  id: "e3",
  at: "2026-11-24T10:00:02.000Z",
  causationId: "e1",
  actor,
  kind: "checkpoint",
};

test("`parseEvent` refuses an event nested deeper than `MAX_DEPTH`, however deep, measuring it without recursion: one 100,000 arrays deep is refused (`nests deeper than 64 arrays and objects`), not a stack overflow [event.depth.parse]", () => {
  let message: unknown = "x";
  for (let i = 0; i < 100_000; i++) message = [message];
  expect(parseEvent({ ...checkpoint, data: { message } })).toEqual({
    ok: false,
    issues: ["nests deeper than 64 arrays and objects"],
  });
});

test("each issue of a refused parse is a sentence a caller can show as it stands, naming the path of the value it refuses, what it must be and what it was: `data.message must be a string (was a number)` [kind.parse.issue]", () => {
  expect(parseEvent({ ...checkpoint, data: { message: 5 } })).toEqual({
    ok: false,
    issues: ["data.message must be a string (was a number)"],
  });
  const content = [{ type: "image", source: { kind: "ftp" } }];
  const data = { inputId: "i", gateId: "g", answer: { content } };
  const { causationId: _cause, ...input } = checkpoint;
  const answer = parseEvent({ ...input, kind: "input.answer", data });
  expect(answer.ok ? [] : answer.issues).toEqual([
    expect.stringContaining(
      'data.answer.content[0].source.kind must be "blob", "file-reference" or "url" (was "ftp")',
    ),
  ]);
});
