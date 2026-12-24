import type { AgentSpec as Lower, Before, SeamContext } from "../../lower.ts";
import type { HashAs } from "../../durable.ts";
import { totalUsage } from "@corbits-experimental/core-protocol";
import { sourceOf, type ModelRef } from "../model.ts";
import { serving } from "../serving.ts";
import { schemaOf } from "../shape.ts";
import { shaped, toldOf, type Held } from "./reply.ts";
import type { AgentSpec } from "./spec.ts";
import type { Tool } from "../tool.ts";

type Spec<C> = AgentSpec<unknown, boolean, C>;

/** Leaves the model an agent asks where the ports of the cycle it asks in find it, and nowhere else. */
export function asking(model: ModelRef): ReturnType<typeof sourceOf> {
  const source = sourceOf(model);
  serving()?.models.set(source.sourceId, model);
  return source;
}

function budget(
  { name, limits: { tokensPerRun: most } = {} }: Spec<never>,
  ctx: SeamContext,
): Before | undefined {
  if (most === undefined) return undefined;
  const { input, output } = totalUsage(ctx.state);
  const spent = input + output;
  if (spent < most) return undefined;
  return {
    fail: {
      code: "over-budget",
      message: `agent ${name} spent ${String(spent)} tokens of ${String(most)}`,
    },
  };
}

/** What the hash of an agent reads: what its author gave, and never a function of this file, so that this file may be written anew without a run losing its agent. A function is read by its source, a shape by its schema. The names of the keys are in every such hash. */
export function hashAsOf<C>(spec: Spec<C>): HashAs {
  const { config, model, instructions, before, after, show } = spec;
  const given = {
    config,
    before,
    after,
    show,
    output: spec.output && schemaOf(spec.output),
    tokensPerRun: spec.limits?.tokensPerRun,
  };
  const isPlain =
    typeof instructions === "string" &&
    Object.values(given).every((one) => one === undefined || one === null);
  const asks = approvesOf(spec.tools);
  return {
    systemPrompt: instructions,
    config: isPlain ? undefined : { ...given, instructions },
    before: undefined,
    after: undefined,
    show: undefined,
    ...(typeof model === "function" ? { source: model } : {}),
    ...(asks.length > 0 ? { approve: Object.fromEntries(asks) } : {}),
  };
}

// Whom a tool asks is no part of what the model sees of it, and so has to be said beside it.
function approvesOf(
  tools: Spec<never>["tools"] = [],
): (readonly [string, unknown])[] {
  if (tools === "port") return [];
  return (tools as readonly Partial<Tool>[]).flatMap(({ name, approve }) =>
    name === undefined || approve === undefined ? [] : [[name, approve]],
  );
}

/** The functions of an agent, in the form of the package below. */
export function seams<C>(spec: Spec<C>, held: Held): Partial<Lower<C>> {
  const { config, model, instructions, output, limits } = spec;
  const { before, after, show } = spec;
  const told = toldOf(output);
  return {
    systemPrompt:
      typeof instructions === "string"
        ? instructions + told
        : (ctx) => instructions(ctx) + told,
    ...(typeof model === "function"
      ? { source: (ctx: SeamContext<C>) => asking(model(ctx)) }
      : {}),
    ...(typeof model === "object" ? { source: sourceOf(model) } : {}),
    ...(config === undefined ? {} : { config }),
    ...(show ? { show: (ctx) => show(ctx) } : {}),
    ...(before || limits?.tokensPerRun !== undefined
      ? {
          before: (ctx: SeamContext<C>) =>
            budget(spec as unknown as Spec<never>, ctx) ?? before?.(ctx),
        }
      : {}),
    ...(after || output
      ? {
          after: (ctx: SeamContext<C>) =>
            shaped(held, ctx.state) ?? after?.(ctx),
        }
      : {}),
  };
}
