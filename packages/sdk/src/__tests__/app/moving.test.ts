// Whoever comes from 0.48 finds every value they imported in MOVING.md.
import { expect, test } from "bun:test";
import { join } from "node:path";

// What the three packages that go exported at 0.48.0, types left out.
const OLD = {
  core: "asTool call compute defineAgent defineDirector defineWorkflow equals extend firstOf from list literal loadWorkflow loop map merge object race receive run send tool wait wasm",
  "core-local":
    "LocalError callTool createLocalRuntime createStoresMemory defineTool runLocal say virtualTime",
  "core-worker": "createWorker",
};

test("every value of 0.48 stands in the old column of MOVING.md", async () => {
  const page = await Bun.file(
    join(import.meta.dir, "../../../MOVING.md"),
  ).text();
  const cells = page
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .map((line) => line.split(" | ")[0] ?? "");
  const code = cells.flatMap((cell) => cell.match(/`[^`]+`/gu) ?? []);
  const old = new Set(code.flatMap((one) => one.match(/[A-Za-z]+/gu) ?? []));
  const names = Object.values(OLD).flatMap((all) => all.split(" "));
  expect(names).toHaveLength(33);
  expect(names.filter((name) => !old.has(name))).toEqual([]);
});
