import { asTool, type AgentSpec as Lower } from "../../lower.ts";
import { agentHashedAs } from "../../durable.ts";
import type { ToolDefinition } from "@corbits-experimental/core-protocol";
import { named, read } from "../shape.ts";
import { ending as mustEnd, type AnyDirector } from "../typed.ts";
import { checkConfig } from "./config.ts";
import { ending, type Held } from "./reply.ts";
import { asking, hashAsOf, seams } from "./seams.ts";
import type { Agent, AgentSpec, AgentTool, AsToday } from "./spec.ts";

const isDirector = (t: AgentTool): t is AnyDirector => "decide" in t;
const nameOf = (t: AgentTool): string => (isDirector(t) ? t.ref : t.name);

function lowered(owner: string, t: AgentTool): ToolDefinition {
  if (!isDirector(t)) return t;
  mustEnd(`agent ${owner}`, t);
  const { description } = t as { description?: string };
  if (!description) {
    throw new TypeError(
      `agent ${owner}: ${t.ref} is one of its tools and needs a description`,
    );
  }
  return asTool(t, { name: t.ref, description, wait: true });
}

const TODAY = [
  "inference",
  "retry",
  "compactAtTokens",
  "compactor",
  "isolation",
  "modules",
  "gateTimeoutMs",
] as const satisfies readonly (keyof AsToday<unknown>)[];
const asToday = (spec: object): Partial<Lower<unknown>> =>
  Object.fromEntries(
    TODAY.filter((key) => key in spec).map((key) => [
      key,
      (spec as Record<string, unknown>)[key],
    ]),
  );

function turnsOf(name: string, turns?: number): number | undefined {
  if (turns === undefined || (Number.isInteger(turns) && turns > 0)) {
    return turns;
  }
  throw new TypeError(
    `agent ${name}: limits.turnsPerReply must be a positive integer, got ${String(turns)}`,
  );
}

export function agent<
  const N extends string,
  Out = string,
  const Open extends boolean = false,
  C = undefined,
>(spec: AgentSpec<Out, Open, C, N>): Agent<Out, Open, N> {
  const { name, description, model, output, limits, previous } = spec;
  const { conversation = false, tools = [] } = spec;
  named("agent", name);
  checkConfig(name, spec.config);
  const turnsPerReply = turnsOf(name, limits?.turnsPerReply);
  const held: Held = { name, output, turnsPerReply };
  const lower = {
    ...asToday(spec),
    ...seams(spec, held),
    id: name,
    ...(tools === "port" ? {} : { tools: tools.map((t) => lowered(name, t)) }),
    ...(turnsPerReply === undefined ? {} : { maxTurns: turnsPerReply }),
    ...(conversation ? { conversation: "open" } : {}),
  } as Lower<unknown>;
  const director = agentHashedAs(lower, hashAsOf(spec));
  return {
    ...director,
    name,
    description,
    open: conversation as Open,
    offers: tools === "port" ? [] : tools.map((t) => nameOf(t)),
    decide: (state, cause) => {
      if (typeof model === "object") asking(model);
      const all = director.decide(state, cause);
      return all.map((c) => ending(c, held, { state, all }));
    },
    read: (text) =>
      (output ? read(output, text, `the reply of ${name}`) : text) as Out,
    ...(spec.isolation ? { isIsolated: true } : {}),
    ...(previous ? { previous } : {}),
  };
}
