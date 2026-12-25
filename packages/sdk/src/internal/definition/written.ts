import type {
  Module,
  ToolDefinition,
} from "@corbits-experimental/core-protocol";

// How a definition writes what it uses, for its hash to read. It stands apart
// from the hash (hash.ts), which needs all that a function's library brings.

// Orders entries by key in code-unit order, so the order never depends on
// the locale.
export function byKey(
  [a]: readonly [string, unknown],
  [b]: readonly [string, unknown],
): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// A tool as the model sees it. A spec may hold a whole tool (a definition
// with its handler); only the definition reaches the hash and the request.
export function definitionOf(tool: ToolDefinition): ToolDefinition {
  const { name, description, inputSchema } = tool;
  return { name, description, inputSchema };
}

// How a spec's hash names a module it declares.
export function moduleRef(module: Pick<Module, "name" | "version">): string {
  return `${module.name}@${String(module.version)}`;
}
