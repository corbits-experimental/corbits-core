// Every TypeScript block in the documents below runs as written, and prints
// what its `console.log(...); // <json>` comments say it prints.

import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { outputMismatch } from "@corbits-experimental/core-tests-support";

const root = join(import.meta.dir, "..", "..", "..");
// The generated spec pages under .ai/docs/spec/ quote interfaces, not
// programs, so none is here. Nor is the root README: its example calls a
// real model and the reader's own forecast service.
const READMES = [
  join("packages", "local", "README.md"),
  join("packages", "worker", "README.md"),
];

function blocksOf(path: string): string[] {
  const text = readFileSync(join(root, path), "utf8");
  return [...text.matchAll(/```ts\n([\s\S]*?)```/gu)].map(
    (match) => match[1] ?? "",
  );
}

// Inside the examples package, which depends on every package, so a
// block's imports resolve as they would for a reader of any document.
const dir = mkdtempSync(join(root, "examples", ".readme-"));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

for (const readme of READMES) {
  const blocks = blocksOf(readme);

  test(`${readme} has its blocks`, () => {
    expect(blocks.length).toBeGreaterThanOrEqual(1);
  });

  for (const [index, source] of blocks.entries()) {
    test(`${readme} block ${String(index + 1)} runs as written`, () => {
      const name = readme.replaceAll(/[^A-Za-z]/gu, "-");
      const file = join(dir, `${name}-${String(index + 1)}.ts`);
      writeFileSync(file, source);
      const result = Bun.spawnSync(["bun", file], {
        cwd: dir,
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(result.stderr.toString()).toBe("");
      expect(result.exitCode).toBe(0);
      expect(outputMismatch(source, result.stdout.toString())).toBeUndefined();
    });
  }
}
