// Reading a run back needs nothing but the protocol. The first half writes
// a run to a jsonl log store, which keeps each event as one line of a file.
// The second half reads that file with plain file reads, checks that each
// line is an event, and folds the events: no executor, no SDK, no adapter.
// A log written by any program, in any language, reads the same way.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogStoreJsonl } from "@corbits-experimental/core-adapter-log-store-jsonl";
import { runLocal } from "@corbits-experimental/core-local";
import {
  parseLog,
  runState,
  textOf,
} from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";

const logDir = mkdtempSync(join(tmpdir(), "intx-replay-"));
const agent = defineAgent({ id: "greeter", systemPrompt: "Greet the user." });
const { runId } = await runLocal(agent, {
  input: "Hi, I'm Ada.",
  script: ["Hello, Ada!"],
  ports: { logStore: createLogStoreJsonl({ dir: logDir }) },
});

// From here on, the code uses only the file and @corbits-experimental/core-protocol.
const parsed = parseLog(readFileSync(join(logDir, runId, "log.jsonl"), "utf8"));
console.log(parsed.ok); // true
if (!parsed.ok) throw new Error(parsed.issues.join("; "));
const state = runState.fold(parsed.value);

console.log(state.status.status); // "completed"
const transcript = state.conversation.map(
  ({ turn }) => `${turn.role}: ${textOf(turn)}`,
);
console.log(transcript); // ["user: Hi, I'm Ada.", "assistant: Hello, Ada!"]

rmSync(logDir, { recursive: true });
