// What an agent decides is data: agent/decide.jsonl and agent/define.jsonl in
// the protocol's corpus (conformance-rows.test.ts runs them). What stays
// here is TypeScript's own: the hash, and the wording of `defineAgent`'s
// refusals, whose codes the rows match.

import { expect, test } from "bun:test";
import { defineAgent, type AgentSpec } from "../internal/lower.ts";
import { agent, source, tools } from "./agent-fixtures.ts";

test("the hash is stable and covers the definition [director-version.hash]", () => {
  const same = defineAgent({
    source,
    tools,
    systemPrompt: "Be brief.",
    id: "editor",
    maxTurns: 3,
    retry: { backoffMs: 100, attempts: 2 },
  });
  const other = defineAgent({ id: "editor", systemPrompt: "Be long.", source });
  expect(same.hash).toBe(agent.hash);
  expect(other.hash).not.toBe(agent.hash);
  expect(agent.ref).toBe("editor");
});

test("a default spelled out hashes as one left out [sdk.agent.hash.defaults]", () => {
  const smallest = defineAgent({ id: "editor", systemPrompt: "Be brief." });
  const spelled = defineAgent({
    id: "editor",
    systemPrompt: "Be brief.",
    source: { sourceId: "default" },
    maxTurns: 50,
  });
  expect(spelled.hash).toBe(smallest.hash);
});

test("the `inference` options count in the hash [sdk.agent.hash]", () => {
  const thinking = defineAgent({
    id: "editor",
    systemPrompt: "Be brief.",
    tools,
    inference: { maxTokens: 400, thinking: { enabled: true } },
  });
  const plain = defineAgent({ id: "editor", systemPrompt: "Be brief." });
  expect(thinking.hash).not.toBe(plain.hash);
});

test.each<[string, Partial<AgentSpec>, RegExp]>([
  ["an empty id", { id: "" }, /id "" is not a name: it is empty/u],
  ["an id with a space", { id: "tag line" }, /id "tag line" is not a name/u],
  ["an id with an empty segment", { id: "team//editor" }, /empty segment/u],
  [
    "`isolation` without `tools`: an isolated agent declares its `tools` [sdk.agent.define.throws]",
    { isolation: {} },
    /isolation needs tools/u,
  ],
  [
    "a handle outside the id characters",
    { tools, isolation: { credentials: { key: "a b" } } },
    /credential key: handle a b is not a protocol id/u,
  ],
  ["maxTurns of 0", { maxTurns: 0 }, /maxTurns must be a positive integer/u],
  [
    "no retry attempts",
    { retry: { attempts: 0, backoffMs: 1 } },
    /retry.attempts must be a positive integer/u,
  ],
  [
    "two tools of one name",
    { tools: [...tools, ...tools] },
    /two tools are named wordCount/u,
  ],
])("defineAgent rejects %s [sdk.agent.define.throws]", (_name, spec, error) => {
  expect(() =>
    defineAgent({ id: "editor", systemPrompt: "Be brief.", ...spec }),
  ).toThrow(error);
});

test("defineAgent refuses a `retry` that gives no `attempts`, with code `retry-attempts`", () => {
  const spec = {
    id: "editor",
    systemPrompt: "Be brief.",
    retry: { backoffMs: 1 },
  } as unknown as AgentSpec;
  expect(() => defineAgent(spec)).toThrow(
    expect.objectContaining({ code: "retry-attempts" }),
  );
});
