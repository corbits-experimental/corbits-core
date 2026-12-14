import { realpathSync } from "node:fs";
import type { Tools } from "@corbits-experimental/core-protocol";
import { lspTools } from "./internal/handlers.ts";
import { createPool } from "./internal/pool.ts";
import { lspPort } from "./internal/port.ts";

export interface LanguageServerCommand {
  // argv of a server speaking LSP over stdio, started in the workdir.
  command: readonly string[];
}

export interface ToolsLspOptions {
  workdir: string;
  // Keyed by LSP language id (`typescript`, `python`, ...), which a file's
  // extension selects.
  servers: Readonly<Record<string, LanguageServerCommand>>;
  // Bounds server start-up, each request, and the wait for diagnostics.
  timeoutMs?: number;
  // A Tools port to compose: its tools are listed beside these and its calls
  // pass through, and after a successful call to a tool in `diagnoseAfter`
  // (none unless given) the file named by its `path` argument is checked and
  // any diagnostics are appended to the result, so a model sees the errors
  // its edit introduced.
  inner?: Tools;
  diagnoseAfter?: readonly string[];
}

const DEFAULT_TIMEOUT_MS = 10_000;

// Servers are long-lived child processes; disposing the port stops them.
export function createToolsLsp(
  options: ToolsLspOptions,
): Tools & AsyncDisposable {
  // Throws for a missing workdir: a wiring mistake, caught at construction.
  const realRoot = realpathSync(options.workdir);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const pool = createPool(options.servers, realRoot, timeoutMs);
  const lsp = lspTools({ realRoot, timeoutMs, pool });
  const port = lspPort(
    lsp,
    options.inner,
    new Set(options.diagnoseAfter ?? []),
  );
  return { ...port, [Symbol.asyncDispose]: () => pool.dispose() };
}
