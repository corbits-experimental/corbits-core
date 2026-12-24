import { expect, test } from "bun:test";
import type { AgentContext } from "../internal/agent/context.ts";
import { defineAgent } from "../internal/lower.ts";
import { tools } from "./agent-fixtures.ts";
import { Log, STARTED } from "./log.ts";

// What an agent's requests hold is data (agent/decide.jsonl); what stays is
// TypeScript's own: the hash, the director's `tools`, and what a function
// of the spec is given.

const spec = { id: "editor", systemPrompt: "Be brief." };

test('a spec with every default spelled out (`source` `{ sourceId: "default" }`, `inference` `{}`, `maxTurns` 50, `conversation` `single`, `retry` 3 attempts and 1000 ms) hashes as the smallest does [sdk.agent.spec][sdk.agent.hash.defaults]', () => {
  const spelled = defineAgent({
    ...spec,
    source: { sourceId: "default" },
    inference: {},
    maxTurns: 50,
    conversation: "single",
    retry: { attempts: 3, backoffMs: 1000 },
  });
  expect(spelled.hash).toBe(defineAgent(spec).hash);
});

test("a tool given as a whole value, its handler beside its definition, is offered by the director as given (`Director.tools`), while the hash holds only its `name`, `description` and `inputSchema` [sdk.agent.tools.as-given][sdk.agent.tools.definition-alone]", () => {
  const [definition] = tools;
  const whole = { ...definition!, handler: () => "2 words", timeoutMs: 5 };
  const holding = defineAgent({ ...spec, tools: [whole] });
  expect(holding.tools?.[0]).toBe(whole);
  expect(holding.hash).toBe(defineAgent({ ...spec, tools }).hash);
});

test("a function of the spec is given `AgentContext = { state, cause, runId, config }`: the run's state, the cause being decided on, its run id and the spec's `config` [sdk.agent.seam.context]", () => {
  const seen: AgentContext<{ limit: number }>[] = [];
  const asking = defineAgent({
    id: "editor",
    tools,
    config: { limit: 2 },
    systemPrompt: (ctx) => {
      seen.push(ctx);
      return "Be brief.";
    },
  });
  const log = new Log().started("Hi");
  asking.decide(log.state(), STARTED);
  expect(Object.keys(seen[0]!).toSorted()).toEqual([
    "cause",
    "config",
    "runId",
    "state",
  ]);
  expect(seen[0]).toMatchObject({
    cause: STARTED,
    runId: "run-1",
    config: { limit: 2 },
    state: { status: { status: "running" } },
  });
});

const limited = (limit: number) =>
  defineAgent({ ...spec, systemPrompt: () => `At most ${String(limit)}.` });

test("a function of the spec is hashed by its source text: another body is another hash, while a constant it closes over changes nothing, where the same value in `config` does [sdk.agent.seam.source-hashed][sdk.agent.seam.config-hashed]", () => {
  expect(limited(1).hash).toBe(limited(2).hash);
  const reworded = defineAgent({ ...spec, systemPrompt: () => "At most 1." });
  expect(reworded.hash).not.toBe(limited(1).hash);
  const configured = (limit: number) =>
    defineAgent({
      ...spec,
      config: { limit },
      systemPrompt: ({ config }) => `At most ${String(config.limit)}.`,
    });
  expect(configured(1).hash).not.toBe(configured(2).hash);
  const options = defineAgent({ ...spec, inference: { maxTokens: 9 } });
  const ofContext = defineAgent({
    ...spec,
    inference: () => ({ maxTokens: 9 }),
  });
  expect(ofContext.hash).not.toBe(options.hash);
});
