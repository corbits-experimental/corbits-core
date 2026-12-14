import { expect, test } from "bun:test";
import { match, type Matching } from "../conformance/match.ts";
import { readVectors } from "../conformance/vectors.ts";

// The matching rule's operator table (match/operators.jsonl), which the Go
// runner's matcher is held to as well (conformance-go/match_test.go): each
// row's answer matches or not as the row says, and a row with an operator
// the format does not name is refused, never passed.

interface Given {
  readonly expected: unknown;
  readonly actual: unknown;
  readonly matching: Matching;
}

type Answer = { matches: boolean } | { refused: { code: string } };

function judged(given: Given): Answer {
  try {
    return {
      matches:
        match(given.expected, given.actual, { matching: given.matching }) ===
        undefined,
    };
  } catch (error) {
    if (!String(error).includes("unknown operator")) throw error;
    return { refused: { code: "unknown-operator" } };
  }
}

for (const row of readVectors<Given, Answer>("match/operators.jsonl")) {
  test(`${row.name} [${(row.rules ?? []).join("][")}]`, () => {
    expect(judged(row.given)).toEqual(row.answer);
  });
}
