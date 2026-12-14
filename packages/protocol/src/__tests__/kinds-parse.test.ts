import { expect, test } from "bun:test";
import { goldenLogs } from "../conformance/golden.ts";
import { parseEvent } from "../index.ts";

// What `parseEvent` and the exported shapes take of a value is in
// conformance/parse/. What is left is what the golden logs, as fixtures,
// must be for those rows to mean anything.

const events = Object.values(goldenLogs).flat();

test("every event of the golden logs parses, and `checkpoint` is the one kind among them with no `<class>.` prefix [kind.name]", () => {
  const kinds = [...new Set(events.map((event) => event.kind))];
  const unprefixed = kinds.filter((kind) => !/^[a-z]+\.[^.]/u.test(kind));
  expect(unprefixed).toEqual(["checkpoint"]);
  expect(events.filter((event) => !parseEvent(event).ok)).toEqual([]);
});
