import type { Director } from "@corbits-experimental/core-protocol";
import { definitionHash } from "../definition/hash.ts";
import { isHeld } from "../decision/children.ts";
import { modulesOf } from "../definition/modules.ts";
import { isOpTool } from "./as-tool.ts";
import { decideAgent } from "./decide.ts";
import { isSpawnTool } from "./spawn-tool.ts";
import { resolveAgent, type Agent, type AgentSpec } from "./spec.ts";

export function defineAgent<C = undefined>(spec: AgentSpec<C>): Director {
  return agentHashedAs(spec, {});
}

// An agent for a package that puts functions of its own around the
// author's: `hashAs` is what its hash reads in place of them, or beside
// what the agent is made of, and undefined leaves a field out. What is
// hashed is what the author gave, so a package may write its own functions
// anew and no run loses its definition.
export type HashAs = Readonly<
  Partial<Record<keyof Agent | "approve", unknown>>
>;
export function agentHashedAs<C>(spec: AgentSpec<C>, hashAs: HashAs): Director {
  const agent = resolveAgent(spec);
  // A module's op is the module's adapter's to serve, and a run tool's run
  // the node's to start, neither a tools port's.
  const served = spec.tools?.filter(
    (tool) => !isOpTool(tool) && !isSpawnTool(tool),
  );
  // The directors its run tools hold; one named by its address is not held.
  const directors = Object.values(agent.spawns ?? {}).flatMap(({ child }) =>
    isHeld(child) ? [child] : [],
  );
  const ops = Object.values(agent.ops ?? {});
  const modules = modulesOf(agent.id, [
    ...ops.map((op) => op.module),
    ...(spec.modules ?? []),
  ]);
  return {
    ref: agent.id,
    // The resolved agent, so a default spelled out hashes as left out.
    hash: definitionHash("agent", { ...agent, ...hashAs }),
    // As given, so a node in this process can run a tool by its handler.
    ...(served ? { tools: served } : {}),
    ...(directors.length > 0 ? { directors } : {}),
    ...(modules.length > 0 ? { modules } : {}),
    decide: (state, cause) => decideAgent(agent, state, cause),
  };
}
