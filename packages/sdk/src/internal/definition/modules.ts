import type { Module } from "@corbits-experimental/core-protocol";
import { refusal } from "./refusal.ts";

// The modules a director carries for what it uses, each once. Two modules
// of one name are a composition mistake: the log could not tell them apart.
export function modulesOf(id: string, used: readonly Module[]): Module[] {
  const byName = new Map<string, Module>();
  for (const module of used) {
    const known = byName.get(module.name);
    if (known !== undefined && known !== module) {
      throw refusal(
        `${id}: two modules are named ${module.name}; a director carries one module of a name`,
        "module-twice",
      );
    }
    byName.set(module.name, module);
  }
  return [...byName.values()];
}
