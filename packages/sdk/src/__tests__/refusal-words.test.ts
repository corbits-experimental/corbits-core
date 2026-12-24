// What the SDK says of a definition it refuses. The rows of the corpus match
// a refusal by its code; that its words name what to change is held here
// over every row that refuses one.

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { type } from "arktype";
import { agentOf } from "../internal/conformance/agent-description.ts";
import {
  described,
  type Stored,
} from "../internal/conformance/subjects-workflow.ts";
import { defineWorkflow, from } from "../internal/lower.ts";
import { h } from "./workflow-fixtures.ts";

interface Row<G> {
  readonly rules: readonly string[];
  readonly given: G;
  readonly answer: { readonly refused?: { readonly code: string } };
}

const CORPUS = new URL("../../../protocol/src/conformance/", import.meta.url);

const refused = <G>(path: string): Row<G>[] =>
  readFileSync(new URL(path, CORPUS), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Row<G>)
    .filter(({ answer }) => answer.refused !== undefined);

function words(define: () => unknown): string {
  try {
    define();
    return "";
  } catch (error) {
    return (error as Error).message;
  }
}

const FIELDS: Readonly<Record<string, string>> = {
  "isolation-without-tools": "isolation needs tools",
  "credential-name": "isolation.credentials",
  "credential-handle": "handle a b",
  "max-turns": "maxTurns",
  "retry-attempts": "retry.attempts",
  "retry-backoff": "retry.backoffMs",
  "compact-at-tokens": "compactAtTokens",
  "gate-timeout": "gateTimeoutMs",
  "compactor-keep": "compactor.keep",
  "tool-twice": "two tools",
  "module-twice": "two modules",
  "spawn-wait": "wait",
  "spawn-schedule": "scheduleToStartMs",
  "spawn-ref": "ref",
  "spawn-pool": "pool",
  "spawn-hash": "hash",
};

test("defineAgent names the field of a definition it refuses [sdk.agent.define.throws]", () => {
  const rows = refused<{ agent: Parameters<typeof agentOf>[0] }>(
    "agent/define.jsonl",
  );
  const met = new Set<string>();
  for (const { given, answer } of rows) {
    const { code } = answer.refused!;
    met.add(code);
    const field = code.startsWith("id-") ? "id " : FIELDS[code];
    expect(words(() => agentOf(given.agent))).toContain(field!);
  }
  expect([...met]).toEqual(expect.arrayContaining(Object.keys(FIELDS)));
});

const PLACE = /^workflow \S+: (?:step \S+|its output): \S/u;
// The cases no one step is at fault in.
const WHOLE: Readonly<Record<string, RegExp>> = {
  "no-steps": /^workflow w: has no steps$/u,
  cycle: /^workflow w: steps a -> \w+ -> a wait on each other in a cycle$/u,
};
const REFUSES = "sdk.workflow.define.refuses#";

test("defineWorkflow names the workflow, then the step or its output, and what to change, whatever it refuses; of no steps, or of steps in a cycle, the workflow alone [sdk.workflow.define.throws.message]", () => {
  const rows = ["define", "load", "presence", "race"].flatMap((file) =>
    refused<Stored>(`workflow/stored/${file}.jsonl`),
  );
  const met = new Set<string>();
  for (const { rules, given } of rows) {
    const rule = rules.find((id) => id.startsWith(REFUSES));
    if (rule === undefined) continue;
    const key = rule.slice(REFUSES.length);
    met.add(key);
    expect(words(() => described(given))).toMatch(WHOLE[key] ?? PLACE);
  }
  expect(met.size).toBeGreaterThan(20);
});

test("a workflow of steps is defined by `{ id, steps, tools?, accepts?, output?, takesOver? }`, and is one director [sdk.workflow.define.signature]", () => {
  const tools = [{ name: "h", description: "H.", inputSchema: {} }];
  const flow = defineWorkflow({
    id: "w",
    steps: { a: h() },
    tools,
    accepts: type("string"),
    output: from("steps.a.output"),
    takesOver: ["w-before"],
  });
  expect(flow).toMatchObject({ ref: "w", tools });
  expect(flow.hash).not.toBe(
    defineWorkflow({ id: "w", steps: { a: h() } }).hash,
  );
});
