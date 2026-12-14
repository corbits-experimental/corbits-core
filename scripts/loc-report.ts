// Production TypeScript lines per workspace package, so the size PLAN.md
// budgets is visible on every PR. Counts non-blank lines; tests and .d.ts are
// excluded, and conformance suites, which are test code shipped for
// adapters to run, get a table of their own.

import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const productGlobs = ["packages/*", "packages/adapters/*", "apps/*"];
// Examples are documentation that runs, and demos are programs that show
// Core in use; neither counts against the production budget, so each gets
// a table of its own.
const exampleGlobs = ["examples"];
const demoGlobs = ["demos/*"];
const sourceGlob = new Bun.Glob("**/*.ts");

type Kind = "production" | "conformance";

function kindOf(path: string): Kind | null {
  const parts = path.split("/");
  const excluded =
    path.endsWith(".d.ts") ||
    /\.(test|spec)\.ts$/u.test(path) ||
    parts.includes("node_modules") ||
    parts.includes("__tests__") ||
    parts.includes(".tsbuild") ||
    parts.includes("scripts");
  if (excluded) return null;
  return parts.includes("conformance") ? "conformance" : "production";
}

function countLines(path: string): number {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "").length;
}

function count(dir: string, kind: Kind): number {
  let lines = 0;
  for (const path of sourceGlob.scanSync({
    cwd: join(root, dir),
    onlyFiles: true,
  })) {
    if (kindOf(path) === kind) lines += countLines(join(root, dir, path));
  }
  return lines;
}

function rowsOf(
  patterns: string[],
  kind: Kind = "production",
): [string, number][] {
  const rows: [string, number][] = [];
  for (const pattern of patterns) {
    const glob = new Bun.Glob(`${pattern}/package.json`);
    for (const manifest of glob.scanSync({ cwd: root, onlyFiles: true })) {
      const dir = manifest.slice(0, -"/package.json".length);
      const { name } = JSON.parse(
        readFileSync(join(root, manifest), "utf8"),
      ) as { name?: string };
      rows.push([name ?? dir, count(dir, kind)]);
    }
  }
  return rows.toSorted(([a], [b]) => a.localeCompare(b));
}

function printTable(rows: [string, number][]): void {
  const total = rows.reduce((sum, [, lines]) => sum + lines, 0);
  console.log("| Package | Lines |");
  console.log("| --- | ---: |");
  for (const [name, lines] of rows) console.log(`| ${name} | ${lines} |`);
  console.log(`| **Total** | **${total}** |`);
}

function printSection(title: string, rows: [string, number][]): void {
  if (rows.length === 0) return;
  console.log(`\n### ${title}\n`);
  printTable(rows);
}

printTable(rowsOf(productGlobs));
printSection(
  "conformance",
  rowsOf(productGlobs, "conformance").filter(([, lines]) => lines > 0),
);
printSection("examples", rowsOf(exampleGlobs));
printSection("demos", rowsOf(demoGlobs));
