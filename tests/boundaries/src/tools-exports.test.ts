// What the tools adapters export, read from their source: no adapter here
// is a dependency of this package, and the rule is about what a module
// declares, not about what it does.

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const repo = join(import.meta.dir, "..", "..", "..");

// The value names a module exports: declarations and non-type
// `export { ... }` lists. Types are left out; they define nothing a model is
// offered.
function valueExports(path: string): { name: string; kind: string }[] {
  const source = readFileSync(join(repo, path), "utf8");
  const declared = source.matchAll(
    /^export\s+(?:async\s+)?(function|const|let|var|class|enum)\s+(\w+)/gmu,
  );
  const listed = source.matchAll(/^export\s*\{([^}]*)\}/gmu);
  return [
    ...[...declared].map(([, kind = "", name = ""]) => ({ name, kind })),
    ...[...listed].flatMap(([, names = ""]) =>
      names
        .split(",")
        .map((one) => one.trim())
        .filter((one) => one !== "" && !one.startsWith("type "))
        .map((one) => ({
          name: one.split(/\s+as\s+/u).at(-1) ?? one,
          kind: "list",
        })),
    ),
  ].toSorted((a, b) => a.name.localeCompare(b.name));
}

const toolsAdapter = (name: string) =>
  valueExports(`packages/adapters/tools-${name}/src/index.ts`);

test("the four tools adapters export no tool definition constants: each exports its factory, and tools-posix beside it the function returning the Tools its port is built over [adapter.tools.no-definitions]", () => {
  expect(toolsAdapter("lsp")).toEqual([
    { name: "createToolsLsp", kind: "function" },
  ]);
  expect(toolsAdapter("mail")).toEqual([
    { name: "createToolsMail", kind: "function" },
  ]);
  expect(toolsAdapter("mcp")).toEqual([
    { name: "createToolsMcp", kind: "function" },
  ]);
  expect(toolsAdapter("posix")).toEqual([
    { name: "createToolsPosix", kind: "function" },
    { name: "posixTools", kind: "function" },
  ]);
});
