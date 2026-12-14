import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  OPERATIONS_FILE,
  operationsFile,
  STATES,
  stateFiles,
} from "../../scripts/conformance.ts";

// What `bun run conformance` writes from the reference: these fail until it
// is run again.

test("states/ holds what `bun run conformance` writes, for each golden log [fixture.generated]", () => {
  const written = stateFiles();
  const files = readdirSync(STATES).filter((file) => file.endsWith(".jsonl"));
  expect(files.toSorted()).toEqual(
    Object.keys(written)
      .map((name) => `${name}.jsonl`)
      .toSorted(),
  );
  for (const [name, text] of Object.entries(written)) {
    expect(readFileSync(join(STATES, `${name}.jsonl`), "utf8")).toBe(text);
  }
});

test("ports/operations.jsonl is what `bun run conformance` writes [op.operations]", () => {
  expect(readFileSync(OPERATIONS_FILE, "utf8")).toBe(operationsFile());
});
