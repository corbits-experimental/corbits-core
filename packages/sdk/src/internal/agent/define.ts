import type { Director } from "@corbits-experimental/core-protocol";
import { definitionHash } from "../hash.ts";
import { isHeld } from "../children.ts";
import { isOpTool, modulesOf } from "../modules.ts";
import { decideAgent } from "./decide.ts";
import { isSpawnTool } from "./spawn-tool.ts";
import { resolveAgent, type AgentSpec } from "./spec.ts";

export function defineAgent<C = undefined>(spec: AgentSpec<C>): Director {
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
    hash: definitionHash("agent", agent),
    // As given, so a node in this process can run a tool by its handler.
    ...(served ? { tools: served } : {}),
    ...(directors.length > 0 ? { directors } : {}),
    ...(modules.length > 0 ? { modules } : {}),
    decide: (state, cause) => decideAgent(agent, state, cause),
  };
}
