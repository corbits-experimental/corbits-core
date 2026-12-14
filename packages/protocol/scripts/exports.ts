import { readFileSync } from "node:fs";

// EXPORTS.md: every name each entry point of @corbits-experimental/core-protocol exports,
// with its line from exports.json. The names come from the entry points
// themselves, so an export without a line, or a line for a name that is not
// exported, stops `bun run schema`, and the protocol's tests fail while the
// file is stale.

const ENTRIES = {
  "@corbits-experimental/core-protocol": "../src/index.ts",
  "@corbits-experimental/core-protocol/conformance":
    "../src/conformance/index.ts",
  "@corbits-experimental/core-protocol/conformance/bun":
    "../src/conformance/bun.ts",
} as const;

type Entry = keyof typeof ENTRIES;

const read = (path: string): string =>
  readFileSync(new URL(path, import.meta.url), "utf8");

// The names an entry exports, through the files it re-exports whole.
function exported(path: string): string[] {
  const source = read(path);
  const own = [...source.matchAll(/export\s*\{([^}]*)\}/gu)]
    .flatMap((block) => (block[1] ?? "").split(","))
    .map((name) => name.trim().replace(/^type\s+/u, ""))
    .filter((name) => name !== "");
  const whole = [...source.matchAll(/export \* from "([^"]+)"/gu)].flatMap(
    ([, file]) =>
      exported(new URL(file ?? "", new URL(path, import.meta.url)).href),
  );
  return [...own, ...whole];
}

function section(entry: Entry, lines: Record<string, string>): string {
  const names = exported(ENTRIES[entry]);
  const stray = Object.keys(lines).filter((name) => !names.includes(name));
  if (stray.length > 0) {
    throw new Error(
      `exports.json: ${entry} does not export ${stray.join(", ")}`,
    );
  }
  const listed = names
    .toSorted((a, b) => a.localeCompare(b, "en"))
    .map((name) => {
      const line = lines[name];
      if (line === undefined) {
        throw new Error(`exports.json: no line for ${entry}'s ${name}`);
      }
      return `- \`${name}\`: ${line}`;
    });
  return [`## \`${entry}\``, "", ...listed].join("\n");
}

export function exportsDocument(): string {
  const lines = JSON.parse(read("./exports.json")) as Record<
    Entry,
    Record<string, string>
  >;
  const sections = (Object.keys(ENTRIES) as Entry[]).map((entry) =>
    section(entry, lines[entry]),
  );
  return [
    "# Exports",
    "",
    "Every name `@corbits-experimental/core-protocol` exports, one line each, written by `bun run",
    "schema` from `packages/protocol/scripts/exports.json`.",
    "",
    sections.join("\n\n"),
    "",
  ].join("\n");
}
