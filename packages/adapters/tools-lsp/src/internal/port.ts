import { createToolsFromHandlers } from "@corbits-experimental/core-adapter-kit";
import type {
  PortResult,
  ToolCall,
  ToolResult,
  Tools,
} from "@corbits-experimental/core-protocol";
import { formatDiagnostics } from "./format.ts";
import type { Lsp } from "./handlers.ts";

type RunResult = PortResult<{ result: ToolResult }>;

// Best effort: the inner call has happened, so neither a diagnostics failure
// nor an abort from here on may hide its result.
async function withDiagnostics(
  lsp: Lsp,
  call: ToolCall,
  result: ToolResult,
  signal: AbortSignal,
): Promise<RunResult> {
  const raw = call.arguments["path"];
  const unchanged: RunResult = { ok: true, output: { result } };
  if (typeof raw !== "string" || typeof result.content !== "string") {
    return unchanged;
  }
  const found = await lsp.check(raw, signal).catch(() => null);
  if (found === null || found.length === 0) {
    return unchanged;
  }
  const content = `${result.content}\n${formatDiagnostics(raw, found)}`;
  return { ok: true, output: { result: { ...result, content } } };
}

// The LSP tools themselves, composed over `inner` when given: its tools are
// listed first and every call to a name this port does not own goes to it.
export function lspPort(
  lsp: Lsp,
  inner: Tools | undefined,
  diagnoseAfter: ReadonlySet<string>,
): Tools {
  const own = createToolsFromHandlers({ tools: lsp.tools });
  const owned = new Set(lsp.tools.map((tool) => tool.name));
  if (inner === undefined) return own;
  return {
    async list(input, context, signal) {
      const mine = await own.list(input, context, signal);
      if (!mine.ok) return mine;
      const theirs = await inner.list(input, context, signal);
      if (!theirs.ok) return theirs;
      const tools = [...theirs.output.tools, ...mine.output.tools];
      return { ok: true, output: { tools } };
    },
    async run(input, context, signal) {
      const { call } = input;
      if (owned.has(call.name)) return own.run(input, context, signal);
      const result = await inner.run(input, context, signal);
      if (!result.ok || result.output.result.isError === true) return result;
      if (!diagnoseAfter.has(call.name)) return result;
      return withDiagnostics(lsp, call, result.output.result, signal);
    },
  };
}
