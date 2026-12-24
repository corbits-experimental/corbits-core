import type { Module } from "@corbits-experimental/core-protocol";
import type { Tool } from "./tool.ts";
import { ending, type AnyDirector } from "./typed.ts";

/** What a workflow may be given to use. */
export type Use = Tool | AnyDirector | Module;

const isModule = (u: Use): u is Module => "ops" in u && "events" in u;
const isDirector = (u: Use): u is AnyDirector => "decide" in u;
const isTool = (u: Use): u is Tool => "handler" in u;

/** Refuses a tool that asks where no model calls it. */
export function withoutApprove(where: string, t: Partial<Tool>): void {
  if (!t.asks) return;
  throw new TypeError(
    `${where}: tool ${t.name ?? ""} takes approve, which asks where a model calls it and not here: ask in a step before it, and give a tool without approve`,
  );
}

/** What a workflow uses, by what it is. */
export function partsOf(
  where: string,
  uses: readonly Use[],
): {
  readonly directors: AnyDirector[];
  readonly tools: Tool[];
  readonly modules?: Module[];
} {
  const tools = uses.filter((u) => isTool(u));
  for (const t of tools) withoutApprove(where, t);
  const byName = new Map<string, Tool>();
  for (const t of tools) {
    const other = byName.get(t.name) ?? t;
    if (other !== t) {
      throw new TypeError(
        `${where}: uses holds two different tools named ${t.name}, and a step finds its tool by the name: give one another name`,
      );
    }
    byName.set(t.name, t);
  }
  const directors = uses.filter((u) => isDirector(u));
  for (const d of directors) ending(where, d);
  const modules = uses.filter((u) => isModule(u));
  return {
    directors,
    tools,
    ...(modules.length > 0 ? { modules } : {}),
  };
}
