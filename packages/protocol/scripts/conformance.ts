// Writes what is generated from the conformance fixtures and the reference:
// src/conformance/states/<log>.jsonl, the state after every event of every
// golden log; the answer of each row of transitions/accepted.jsonl, the
// state after its last event. The protocol's tests fail while any is stale.
// Usage: bun run conformance (from the repository root)

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { format, resolveConfig } from "prettier";
import { eventsOf, type TransitionGiven } from "../src/conformance/fixtures.ts";
import { goldenLogs } from "../src/conformance/golden.ts";
import { readVectors } from "../src/conformance/vectors.ts";
import { OPERATIONS } from "../src/internal/ports/operations.ts";
import { runState } from "../src/internal/projections/run-state.ts";

// Each golden log's states, one line per event: `{ seq, state }`.
export function stateFiles(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(goldenLogs).map(([name, events]) => {
      let state = runState.init();
      const lines = events.map((event) => {
        state = runState.fold([event], state);
        return JSON.stringify({ seq: event.seq, state });
      });
      return [name, `${lines.join("\n")}\n`];
    }),
  );
}

// transitions/accepted.jsonl with each row's answer the state after its
// events, folded by the reference.
function acceptedTransitions(): string {
  const rows = readVectors<TransitionGiven, unknown>(
    "transitions/accepted.jsonl",
  ).map((row) =>
    // Every key but the answer is written by hand (the id, the name, the
    // rules) and must outlive a rewrite, in the order it was written.
    Object.assign(row, {
      answer: runState.fold(eventsOf(row.name, row.given), runState.init()),
    }),
  );
  return `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`;
}

// ports/operations.jsonl: every operation, who calls it and how it is
// carried, one row each, from `OPERATIONS`.
export function operationsFile(): string {
  return `${OPERATIONS.map((row) => JSON.stringify(row)).join("\n")}\n`;
}

export const OPERATIONS_FILE = join(
  import.meta.dir,
  "../src/conformance/ports/operations.jsonl",
);

const ACCEPTED = join(
  import.meta.dir,
  "../src/conformance/transitions/accepted.jsonl",
);

export const STATES = join(import.meta.dir, "../src/conformance/states");

export async function formatted(path: string, text: string): Promise<string> {
  const options = { ...(await resolveConfig(path)), filepath: path };
  return format(text, options);
}

if (import.meta.main) {
  mkdirSync(STATES, { recursive: true });
  for (const [name, text] of Object.entries(stateFiles())) {
    writeFileSync(join(STATES, `${name}.jsonl`), text);
  }
  console.log(
    `conformance: wrote ${String(Object.keys(goldenLogs).length)} state files`,
  );
  mkdirSync(join(OPERATIONS_FILE, ".."), { recursive: true });
  writeFileSync(OPERATIONS_FILE, operationsFile());
  console.log("conformance: wrote ports/operations.jsonl");
  writeFileSync(ACCEPTED, acceptedTransitions());
  console.log("conformance: wrote transitions/accepted.jsonl's answers");
}
