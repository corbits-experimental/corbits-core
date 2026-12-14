import { expect, test } from "bun:test";
import { match, type MatchOptions } from "../conformance/match.ts";
import { corpusValidator } from "../conformance/manifest.ts";
import {
  reportText,
  verdictsByRule,
  type ReportLine,
} from "../conformance/report.ts";

// The matching rule (match.ts) and the report (report.ts) on a small corpus
// of rows that must pass and rows that must fail, so a runner in another
// language can be checked against the same answers.

const exact: MatchOptions = { matching: "exact" };
const subset: MatchOptions = { matching: "subset" };
const fails = (e: unknown, a: unknown, o = exact) =>
  match(e, a, o) !== undefined;

test("a refusal matches by its code only, never its message, wherever `refused` stands", () => {
  const row = { refused: { code: "shape" } };
  expect(fails(row, { refused: { code: "shape", message: "bad seq" } })).toBe(
    false,
  );
  expect(fails(row, { refused: { code: "kind" } })).toBe(true);
  expect(
    fails(
      { refused: "run-busy", kept: [] },
      { refused: { code: "run-busy" }, kept: [] },
    ),
  ).toBe(false);
  expect(fails(row, "accepted")).toBe(true);
});

test("an object matches exactly or as a subset, as its file declares; an undefined key is absent", () => {
  expect(fails({ a: 1 }, { a: 1, b: 2 })).toBe(true);
  expect(fails({ a: 1 }, { a: 1, b: 2 }, subset)).toBe(false);
  expect(fails({ a: 1 }, { a: 1, b: undefined })).toBe(false);
  expect(fails({ a: 1, b: 2 }, { a: 1 }, subset)).toBe(true);
});

test("a plain list is exact; $set and $subsequence declare the other orders", () => {
  expect(fails([1, 2], [2, 1])).toBe(true);
  expect(fails([1, 2], [1, 2, 3])).toBe(true);
  expect(fails({ $set: [1, 2] }, [2, 1])).toBe(false);
  expect(fails({ $set: [1, 2] }, [2, 2])).toBe(true);
  expect(fails({ $subsequence: [1, 3] }, [1, 2, 3])).toBe(false);
  expect(fails({ $subsequence: [3, 1] }, [1, 2, 3])).toBe(true);
});

test("$text is a string holding each of its parts, in any order; with none, any string [scenario.compare.text]", () => {
  expect(fails({ $text: ["a", "c"] }, "abc")).toBe(false);
  expect(fails({ $text: ["c", "a"] }, "abc")).toBe(false);
  expect(fails({ $text: ["d"] }, "abc")).toBe(true);
  expect(fails({ $text: [] }, "")).toBe(false);
  expect(fails({ $text: [] }, 1)).toBe(true);
});

test("a symbolic value binds where it is first met and must recur equal", () => {
  const row = [{ id: { $: "a" } }, { cause: { $: "a" } }];
  expect(fails(row, [{ id: "x1" }, { cause: "x1" }])).toBe(false);
  expect(fails(row, [{ id: "x1" }, { cause: "x2" }])).toBe(true);
  expect(fails({ $set: [{ $: "a" }, { $: "b" }] }, ["p", "q"])).toBe(false);
});

test("the named operators: $absent, $any, $oneOf, $len, $gt, $ne, $literal, $type", () => {
  expect(fails({ owed: { $absent: true } }, { owed: true }, subset)).toBe(true);
  expect(fails({ owed: { $absent: true } }, {}, subset)).toBe(false);
  expect(fails({ a: { $any: true } }, {}, subset)).toBe(true);
  expect(fails({ $oneOf: ["sent", "withheld"] }, "withheld")).toBe(false);
  expect(fails({ $oneOf: ["sent"] }, "withheld")).toBe(true);
  expect(fails({ $len: 2 }, "ab")).toBe(false);
  expect(fails([{ $: "n" }, { $gt: { $: "n" } }], [1, 1])).toBe(true);
  expect(fails([{ $: "n" }, { $ne: { $: "n" } }], ["a", "b"])).toBe(false);
  expect(fails({ $literal: { $set: [] } }, { $set: [] })).toBe(false);
  const validator = corpusValidator();
  const typeOf = (name: string, value: unknown) =>
    validator.check(`../../schema/protocol.schema.json#/$defs/${name}`, value)
      .length === 0;
  expect(
    fails({ $type: "IsoTime" }, "2026-01-01T00:00:00.000Z", {
      ...exact,
      typeOf,
    }),
  ).toBe(false);
  expect(fails({ $type: "IsoTime" }, "yesterday", { ...exact, typeOf })).toBe(
    true,
  );
});

test("an operator the format does not name is refused, not passed", () => {
  expect(() => match({ $regex: "a" }, "a", exact)).toThrow(
    "unknown operator $regex",
  );
});

test("a rule whose rows were all skipped is unproven; one failing row fails it; the report satisfies its schema", () => {
  const lines: ReportLine[] = [
    { row: "f/a", rules: ["x.y", "z.w#k"], result: "pass" },
    { row: "f/b", rules: ["x.y"], result: "skipped", reason: "no subject" },
    {
      row: "f/c",
      rules: ["only.skipped"],
      result: "skipped",
      reason: "no subject",
    },
    { row: "f/d", rules: ["z.w"], result: "fail", reason: "differs" },
  ];
  expect(Object.fromEntries(verdictsByRule(lines))).toEqual({
    "x.y": "pass",
    "z.w": "fail",
    "only.skipped": "unproven",
  });
  const header = {
    report: 1,
    corpus: { format: 1, protocol: "0.45.0" },
    implementation: "test",
    attachment: "in-process",
  } as const;
  const validator = corpusValidator();
  const broken = reportText(header, lines)
    .trimEnd()
    .split("\n")
    .flatMap((line) =>
      validator.check("schemas/report.schema.json", JSON.parse(line)),
    );
  expect(broken).toEqual([]);
});
