// Reads logs with the TypeScript reference: each event through
// `parseEvent`, `validateTransition` against the state before it, and the
// `runState` fold. Prints one JSON line per log, for the Rust tests to
// compare with their own reading.
//
//   bun ts/check.ts <file.jsonl>...

import {
  parseEvent,
  runState,
  validateTransition,
  type RunState,
} from "../../../packages/protocol/src/index.ts";

type Verdict = {
  ok: boolean;
  seq?: number;
  problem?: string;
  code?: string;
  states: unknown[];
};

function read(lines: unknown[]): Verdict {
  let state: RunState = runState.init();
  const states: unknown[] = [];
  for (const value of lines) {
    const parsed = parseEvent(value);
    const seq = (value as { seq?: number }).seq;
    if (!parsed.ok) {
      return { ok: false, seq, problem: parsed.issues.join("; "), states };
    }
    const verdict = validateTransition(state, parsed.value);
    if (!verdict.ok) {
      const { code, message } = verdict.error;
      return { ok: false, seq, code, problem: message, states };
    }
    state = runState.reduce(state, parsed.value);
    states.push(JSON.parse(JSON.stringify(state)));
  }
  return { ok: true, states };
}

async function jsonl(path: string): Promise<unknown[]> {
  const text = await Bun.file(path).text();
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line));
}

const paths = Bun.argv.slice(2);
if (paths.length === 0) {
  console.error("usage: bun ts/check.ts <file.jsonl>...");
  process.exit(2);
}
for (const path of paths) {
  console.log(JSON.stringify({ path, ...read(await jsonl(path)) }));
}
