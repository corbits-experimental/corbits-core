import type {
  GateAnswer,
  Module,
  ResultContent,
  ToolDefinition,
} from "@corbits-experimental/core-protocol";

export interface RetryPolicy {
  // Total attempts, the first included.
  readonly attempts: number;
  // The wait before the first retry; it doubles for each one after.
  readonly backoffMs: number;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// An answer gate's result is the answer's content, for an agent's tool call
// and a workflow's action alike; an answer with none gives its reason.
export function answerContent(answer: GateAnswer): ResultContent {
  return answer.content ?? answer.reason ?? "";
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

// Orders entries by key in code-unit order, so the order never depends on
// the locale.
export function byKey(
  [a]: readonly [string, unknown],
  [b]: readonly [string, unknown],
): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
