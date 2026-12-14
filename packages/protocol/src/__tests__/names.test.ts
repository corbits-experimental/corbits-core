import { describe, expect, test } from "bun:test";
import type { NameGiven } from "../conformance/fixtures.ts";
import { readVectors } from "../conformance/vectors.ts";
import { jsonSchemaOf, Name, parse, patternRefusal } from "../index.ts";
import { allowedBy } from "./json-schema-oracle.ts";

// The name vectors beyond their answers, which are replayed
// with every pure row (conformance-rows): a name is also judged by the
// `Name` schema and its published JSON Schema, which must agree with
// `nameRefusal`.

const nameSchema = jsonSchemaOf(Name);

const NAMES = ["names/valid.jsonl", "names/refused.jsonl"] as const;

describe("name vectors", () => {
  test("the Name schema and its JSON Schema give only a verdict, the one nameRefusal gives a reason for, on every name row [name.refusal.schema-verdict]", () => {
    const wrong = NAMES.flatMap((file) =>
      readVectors<NameGiven, "accepted">(file).flatMap(
        ({ name, given, answer: said }) => {
          if (given.grammar !== "name") return [];
          const valid = said === "accepted";
          const wrongBy: string[] = [];
          if (parse(Name, given.value).ok !== valid)
            wrongBy.push(`${name}: Name`);
          if (allowedBy(nameSchema, given.value) !== valid) {
            wrongBy.push(`${name}: schema`);
          }
          return wrongBy;
        },
      ),
    );
    expect(wrong).toEqual([]);
  });

  test("names are unique", () => {
    const all = [...NAMES, "names/words.jsonl", "names/matches.jsonl"].flatMap(
      (file) => readVectors(file),
    );
    expect(new Set(all.map((v) => v.name)).size).toBe(all.length);
  });
});

// Every name reason that applies to `value`, in no order.
const reasonsOf = (value: string): string[] =>
  [
    value.split("/").includes("") && "empty-segment",
    value.includes("*") && "wildcard",
    /[A-Z]/u.test(value) && "uppercase",
    /[^a-zA-Z0-9*/-]/u.test(value) && "character",
    [...value].length > 100 && "too-long",
  ].filter((reason) => reason !== false);

// Every pair of reasons one name can have at once has a row, so the
// order between them is pinned.
test("a name row holds each pair of reasons that can apply at once [name.vectors.pairs]", () => {
  const rows = readVectors<NameGiven, "accepted">("names/refused.jsonl");
  const held = new Set(
    rows.flatMap(({ given }) => {
      if (given.grammar !== "name") return [];
      const all = reasonsOf(given.value);
      return all.flatMap((a) => all.map((b) => `${a} ${b}`));
    }),
  );
  const order = ["empty-segment", "wildcard", "uppercase", "character"];
  const missing = order.flatMap((a, i) =>
    [...order.slice(i + 1), "too-long"]
      .map((b) => `${a} ${b}`)
      .filter((pair) => !held.has(pair)),
  );
  expect(missing).toEqual([]);
});

test('the reference\'s message for the pattern coder* reads: "coder*" is not a pattern: a * stands alone, as the whole pattern or its last segment (P/*) [name.refusal.message-reference]', () => {
  expect(patternRefusal("coder*")).toEqual({
    reason: "wildcard-in-segment",
    message:
      '"coder*" is not a pattern: a * stands alone, as the whole pattern or its last segment (P/*)',
  });
});
