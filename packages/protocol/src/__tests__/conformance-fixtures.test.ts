import { describe, expect, test } from "bun:test";
import { changedViews, tableRows } from "../../scripts/conformance-tables.ts";
import type { TransitionGiven } from "../conformance/fixtures.ts";
import { before } from "../conformance/subjects-runs.ts";
import { readVectors } from "../conformance/vectors.ts";
import {
  Event,
  jsonSchemaOf,
  runState,
  validateTransition,
  type RunState,
} from "../index.ts";
import { TRANSITION_RULES } from "../internal/transition/transition-rules.ts";
import { allowedBy } from "./json-schema-oracle.ts";

// The language-neutral fixtures beyond their answers, which
// are replayed with every pure row (conformance-rows): parseEvent and the
// published JSON Schema agree on every parse vector, and validateTransition
// refuses each refused transition by the rule the row cites.

const eventSchema = jsonSchemaOf(Event);

// The transition rule a refused row cites, as its key in TRANSITION_RULES.
const transitionOf = (rules: readonly string[]): string | undefined =>
  rules.find((id) => id.startsWith("transition."))?.slice("transition.".length);

const PARSE = ["parse/valid.jsonl", "parse/refused.jsonl"] as const;
const TRANSITIONS = [
  "transitions/refused.jsonl",
  "transitions/accepted.jsonl",
] as const;

describe("parse vectors", () => {
  // JSON Schema bounds no depth, so only a parser refuses
  // a value nested too deep.
  test("the JSON Schema agrees with every row [event.depth.schema][reader.schema]", () => {
    const wrong = PARSE.flatMap((file) =>
      readVectors<unknown, "accepted">(file).flatMap(
        ({ name, label, given, answer }) => {
          const valid = answer === "accepted";
          if (!valid && label === "depth") return [];
          return allowedBy(eventSchema, given) === valid ? [] : [name];
        },
      ),
    );
    expect(wrong).toEqual([]);
  });

  test("names are unique", () => {
    const all = PARSE.flatMap((file) => readVectors(file));
    expect(new Set(all.map((v) => v.name)).size).toBe(all.length);
  });
});

describe("transition rows", () => {
  const refused = readVectors<TransitionGiven, RunState>(TRANSITIONS[0]);

  test("validateTransition refuses each refused row by the transition rule it cites (`transition.<key>`), with that rule's key and code [fixture.read.transition-prefix][fixture.read.rule-branch][conformance.transition.first-broken]", () => {
    const rules: Record<string, { code: string } | undefined> =
      TRANSITION_RULES;
    const wrong = refused.flatMap(({ name, rules: cites = [], given }) => {
      const rule = transitionOf(cites);
      const { state, last } = before(given);
      const result = validateTransition(state, last);
      const error = result.ok ? undefined : result.error;
      if (error === undefined || rule === undefined) return [name];
      const { code } = rules[rule] ?? {};
      return error.rule === rule && error.code === code ? [] : [name];
    });
    expect(wrong).toEqual([]);
  });

  test("the projections stay lenient: the event each refused row ends with still folds into the state, so a log that breaks a rule can be read [conformance.transition.lenient]", () => {
    const unread = refused.flatMap(({ name, given }) => {
      const { state, last } = before(given);
      try {
        runState.fold([last], state);
        return [];
      } catch {
        return [name];
      }
    });
    expect(unread).toEqual([]);
  });

  test("every rule has a refused row in transitions/refused.jsonl, but known-kind, whose events do not parse and are refused in parse/refused.jsonl [transition.known-kind][conformance.transition.refused-rows]", () => {
    const covered = new Set(refused.map((c) => transitionOf(c.rules ?? [])));
    const missing = Object.keys(TRANSITION_RULES).filter(
      (rule) => !covered.has(rule),
    );
    expect(missing).toEqual(["known-kind"]);
    const codes = readVectors<unknown, "accepted">(PARSE[1]).map((v) =>
      typeof v.answer === "object" ? v.answer.refused.code : v.answer,
    );
    expect(codes).toContain(TRANSITION_RULES["known-kind"].code);
  });

  test("row names are unique", () => {
    const all = TRANSITIONS.flatMap((file) => readVectors(file));
    expect(new Set(all.map((c) => c.name)).size).toBe(all.length);
  });
});

test("a test fails while no event of a kind is in the golden logs or the accepted transition rows [view.kinds.covered]", () => {
  const changed = changedViews();
  expect(tableRows().filter((row) => !changed.has(row))).toEqual([]);
});
