import { stat } from "node:fs/promises";
import {
  defineTool,
  resolveInside,
  type Tool,
} from "@corbits-experimental/core-adapter-kit";
import { type } from "arktype";
import { formatDiagnostics, formatHover, formatLocations } from "./format.ts";
import { languageOf } from "./language.ts";
import type { Pool } from "./pool.ts";
import type { Diagnostic, Document, LanguageServer } from "./server.ts";

export interface Lsp {
  tools: Tool[];
  // Diagnostics for a file, or null if none were published in time.
  check(raw: string, signal: AbortSignal): Promise<Diagnostic[] | null>;
}

interface Config {
  realRoot: string;
  timeoutMs: number;
  pool: Pool;
}

const where = type.string.describe("a path relative to the working directory");
// Editors and models count lines and columns from 1; LSP counts from 0.
const from1 = type("number.integer >= 1").describe("an integer from 1");
const position = type({ path: where, line: from1, character: from1 });

async function open(
  config: Config,
  raw: string,
): Promise<{ doc: Document; server: LanguageServer }> {
  const path = await resolveInside(config.realRoot, raw);
  // A language server reads files itself, so only existing ones are handed
  // to one.
  await stat(path).catch(() => {
    throw new Error(`file not found: ${raw}`);
  });
  const languageId = languageOf(path);
  const pending = config.pool.serverFor(languageId);
  if (pending === undefined) {
    throw new Error(`no language server configured for ${languageId}: ${raw}`);
  }
  const server = await pending.catch((error: unknown) => {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `language server for ${languageId} failed to start: ${reason}`,
    );
  });
  const text = await Bun.file(path).text();
  return { doc: { path, text, languageId }, server };
}

export function lspTools(config: Config): Lsp {
  const { timeoutMs } = config;
  const check: Lsp["check"] = async (raw, signal) => {
    const { doc, server } = await open(config, raw);
    return server.diagnostics(doc, timeoutMs, signal);
  };
  const positional = (
    name: string,
    description: string,
    method: string,
    format: (value: unknown) => string,
  ): Tool =>
    defineTool({
      name,
      description,
      input: position,
      handler: async ({ path, line, character }, { signal }) => {
        const { doc, server } = await open(config, path);
        const at = { line: line - 1, character: character - 1 };
        return format(await server.request(method, doc, at, timeoutMs, signal));
      },
    });
  const tools = [
    defineTool({
      name: "diagnostics",
      description:
        "Report a language server's errors and warnings for a file in the working directory.",
      input: type({ path: where }),
      handler: async ({ path }, { signal }) => {
        const found = await check(path, signal);
        return found === null
          ? `no diagnostics published for ${path} within ${String(timeoutMs)}ms`
          : formatDiagnostics(path, found);
      },
    }),
    positional(
      "hover",
      "Show a language server's hover text (type, signature, docs) at a position in a file.",
      "textDocument/hover",
      formatHover,
    ),
    positional(
      "definition",
      "Find where the symbol at a position in a file is defined, as path:line:column.",
      "textDocument/definition",
      (value) => formatLocations(value, config.realRoot),
    ),
  ];
  return { tools, check };
}
