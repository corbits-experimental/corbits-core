import type { Director, parse } from "@corbits-experimental/core-protocol";
import type { Shown } from "./context.ts";

export type Args = Readonly<Record<string, unknown>>;
type Shape = Parameters<typeof parse>[0];

// A director an agent starts by name: whoever serves its ref, in its pool,
// runs it, so the agent does not hold it. `ref` is a name
// or a function of the call's arguments; `hash` pins a literal ref's
// version.
export interface NamedSpawn {
  readonly ref: string | ((args: Args) => string);
  readonly hash?: string;
}

// What a tool that starts a run does: the
// child, the shape its arguments fit, the pool it runs in, how long it may
// wait for an executor before the node fails it (`scheduleToStartMs`), whether the call waits for the child's end, and how
// the child's output is shown.
export interface Spawn {
  readonly child: Director | NamedSpawn;
  readonly input?: Shape;
  readonly pool?: string | ((args: Args) => string);
  readonly scheduleToStartMs?: number;
  readonly wait: boolean;
  readonly result?: (output: unknown) => Shown;
}

export interface SpawnTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly spawn: Spawn;
}

export function isSpawnTool(tool: object): tool is SpawnTool {
  return "spawn" in tool && typeof tool.spawn === "object";
}
