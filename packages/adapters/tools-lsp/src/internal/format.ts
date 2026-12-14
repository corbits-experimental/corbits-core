import { fileURLToPath } from "node:url";
import { relative } from "node:path";
import type { Diagnostic } from "./server.ts";

const MAX_DIAGNOSTICS = 20;
const SEVERITY = ["", "ERROR", "WARN", "INFO", "HINT"];

// Tagged so a model can tell the block apart when it is appended to another
// tool's output.
export function formatDiagnostics(
  raw: string,
  diagnostics: readonly Diagnostic[],
): string {
  if (diagnostics.length === 0) return `no diagnostics for ${raw}`;
  const lines = diagnostics.slice(0, MAX_DIAGNOSTICS).map((d) => {
    const { line, character } = d.range.start;
    const severity = SEVERITY[d.severity ?? 1] ?? "ERROR";
    return `${severity} [${String(line + 1)}:${String(character + 1)}] ${d.message}`;
  });
  const more = diagnostics.length - MAX_DIAGNOSTICS;
  if (more > 0) lines.push(`... and ${String(more)} more`);
  return `<diagnostics file="${raw}">\n${lines.join("\n")}\n</diagnostics>`;
}

type Marked = string | { language?: string; kind?: string; value: string };

export function formatHover(hover: unknown): string {
  const contents = (hover as { contents?: Marked | Marked[] } | null)?.contents;
  if (contents === undefined) return "no hover information";
  const parts = Array.isArray(contents) ? contents : [contents];
  const text = parts
    .map((part) => (typeof part === "string" ? part : part.value))
    .join("\n\n")
    .trim();
  return text === "" ? "no hover information" : text;
}

interface Range {
  start: { line: number; character: number };
}
interface Location {
  uri?: string;
  range?: Range;
  targetUri?: string;
  targetSelectionRange?: Range;
}

// Location and LocationLink both reduce to `path:line:column`, 1-based and
// relative to the workdir when inside it.
export function formatLocations(value: unknown, realRoot: string): string {
  const list = (Array.isArray(value) ? value : [value]) as (Location | null)[];
  const lines: string[] = [];
  for (const location of list) {
    const uri = location?.targetUri ?? location?.uri;
    const range = location?.targetSelectionRange ?? location?.range;
    if (uri === undefined || range === undefined) continue;
    const path = uri.startsWith("file:") ? fileURLToPath(uri) : uri;
    const rel = relative(realRoot, path);
    const shown = rel.startsWith("..") ? path : rel;
    lines.push(
      `${shown}:${String(range.start.line + 1)}:${String(range.start.character + 1)}`,
    );
  }
  return lines.length === 0 ? "no definition found" : lines.join("\n");
}
