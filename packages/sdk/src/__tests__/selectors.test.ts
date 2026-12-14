import { describe, expect, test } from "bun:test";
import { safeId } from "../internal/ids.ts";
import { evaluate, type Selector } from "../internal/workflow/selectors.ts";

const ctx = {
  input: { text: "hi", tags: ["a", "b"], channel: "web" },
  steps: {
    draft: { input: "x", output: { tagline: "Short.", score: 3 } },
    style: { output: "Too long." },
    skipped: {},
    empty: { output: null },
    refund: { error: { message: "card expired", code: "tool-error" } },
  },
};

const RESOLVED: [string, Selector, unknown][] = [
  [
    "from reads a path of dot-separated keys [sdk.workflow.selectors.helpers][sdk.workflow.selectors.path]",
    { from: "input.text" },
    "hi",
  ],
  [
    "from reads an index written [n] after a key [sdk.workflow.selectors.path]",
    { from: "input.tags[1]" },
    "b",
  ],
  [
    "from reads a path into a step's output [sdk.workflow.selectors.helpers]",
    { from: "steps.draft.output.score" },
    3,
  ],
  [
    "literal reads the value itself [sdk.workflow.selectors.helpers]",
    { literal: { n: 1 } },
    { n: 1 },
  ],
  [
    "firstOf reads the first of its operands that has a value, in the order listed, passing a step that did not run or has not completed, which has no output [sdk.workflow.selectors.helpers][sdk.workflow.selectors.first-of][sdk.workflow.selectors.first-of.no-output]",
    {
      firstOf: [
        { from: "steps.skipped.output" },
        { from: "steps.missing.output" },
        { from: "steps.style.output" },
        { literal: "fallback" },
      ],
    },
    "Too long.",
  ],
  [
    "firstOf takes an operand that reads null as one that has a value [sdk.workflow.selectors.first-of]",
    { firstOf: [{ from: "steps.empty.output" }, { literal: "fallback" }] },
    null,
  ],
  [
    "equals reads true when its two operands are the same JSON [sdk.workflow.selectors.helpers]",
    {
      equals: [
        { from: "steps.draft.output" },
        { literal: { score: 3, tagline: "Short." } },
      ],
    },
    true,
  ],
  [
    "equals reads false when its two operands differ [sdk.workflow.selectors.helpers]",
    {
      list: [
        { equals: [{ from: "input.tags" }, { literal: ["a"] }] },
        { equals: [{ literal: { a: 1 } }, { literal: { a: 1, b: 2 } }] },
        { equals: [{ literal: [1] }, { literal: { 0: 1 } }] },
        { equals: [{ literal: "1" }, { literal: 1 }] },
      ],
    },
    [false, false, false, false],
  ],
  [
    "object reads an object of what each selector reads [sdk.workflow.selectors.helpers]",
    {
      object: {
        style: { from: "steps.style.output" },
        score: { from: "steps.draft.output.score" },
        author: { literal: "editor" },
      },
    },
    { style: "Too long.", score: 3, author: "editor" },
  ],
  [
    "list reads a list of what each selector reads, nested selectors and all [sdk.workflow.selectors.helpers]",
    {
      list: [
        { from: "steps.style.output" },
        { object: { text: { from: "input.text" } } },
      ],
    },
    ["Too long.", { text: "hi" }],
  ],
  [
    "merge reads its operands' objects spread in order, a later key winning [sdk.workflow.selectors.helpers][sdk.workflow.selectors.merge]",
    {
      merge: [
        { from: "steps.draft.output" },
        { literal: { score: 4, author: "editor" } },
      ],
    },
    { tagline: "Short.", score: 4, author: "editor" },
  ],
  [
    "merge keeps a key __proto__ as data",
    { merge: [{ literal: JSON.parse('{"__proto__":{"x":1}}') }] },
    JSON.parse('{"__proto__":{"x":1}}'),
  ],
  [
    "from reads at steps.<id>.error the Failure of a step that has failed [sdk.workflow.selectors.error]",
    { from: "steps.refund.error.message" },
    "card expired",
  ],
];

const merge = (operand: Selector): Selector => ({
  merge: [{ literal: {} }, operand],
});

describe("selectors", () => {
  test.each<[string, Selector, unknown]>(RESOLVED)(
    "%s",
    (_name, selector, value) => {
      expect(evaluate(selector, ctx)).toEqual({ ok: true, value });
    },
  );

  test.each<[string, Selector]>([
    ["a path to a missing key does not resolve", { from: "input.nope" }],
    ["a path to an inherited key does not resolve", { from: "input.toString" }],
    ["an index out of range does not resolve", { from: "input.tags[5]" }],
    [
      "a firstOf none of whose operands has a value does not resolve [sdk.workflow.selectors.first-of.none]",
      { firstOf: [{ from: "steps.skipped.output" }, { from: "steps.nope" }] },
    ],
    [
      "an equals with an operand that does not resolve does not resolve",
      { equals: [{ literal: 1 }, { from: "steps.skipped.output" }] },
    ],
    [
      "an object with a part that does not resolve does not resolve",
      { object: { a: { literal: 1 }, b: { from: "steps.draft.error" } } },
    ],
  ])("%s", (_name, selector) => {
    expect(evaluate(selector, ctx).ok).toBe(false);
  });

  test("a merge fails on an operand that is not an object, saying what it was [sdk.workflow.selectors.merge]", () => {
    expect(evaluate(merge({ from: "steps.style.output" }), ctx)).toEqual({
      ok: false,
      message: "merge: operand 2 is a string, not an object",
    });
    expect(evaluate(merge({ from: "input.tags" }), ctx)).toEqual({
      ok: false,
      message: "merge: operand 2 is a list, not an object",
    });
    expect(evaluate(merge({ from: "steps.empty.output" }), ctx)).toEqual({
      ok: false,
      message: "merge: operand 2 is null, not an object",
    });
    expect(evaluate(merge({ from: "steps.skipped.output" }), ctx).ok).toBe(
      false,
    );
  });
});

function id(raw: string): string {
  return safeId(raw);
}

describe("safeId", () => {
  test("keeps an id that fits and hashes one that does not, deterministically", () => {
    expect(id("run-1_step_2")).toBe("run-1_step_2");
    const long = `run_${"x".repeat(200)}_step_1`;
    expect(id(long)).toBe(id(long));
    expect(id(long).length).toBeLessThanOrEqual(128);
    expect(id("a:b")).toMatch(/^a_b_[0-9a-f]{16}$/u);
  });
});
