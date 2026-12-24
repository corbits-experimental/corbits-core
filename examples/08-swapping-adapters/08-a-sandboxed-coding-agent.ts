// The coding agent of 05-a-coding-agent, its tools run in a sandbox. With
// `isolation`, every tool call goes to a sidecar, here a subprocess started
// from the companion file, which serves `posixTools`: the same tools
// `createToolsPosix` is built over, with the same checks. The agent offers
// the model the same list, and the model's shell commands run in the
// sidecar's process, never in this one.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createIsolationSubprocess } from "@corbits-experimental/core-adapter-isolation-subprocess";
import { posixTools } from "@corbits-experimental/core-adapter-tools-posix";
import { agent, toolResults } from "@corbits-experimental/core";
import { calls, testRuntime } from "@corbits-experimental/core/testing";

const workdir = mkdtempSync(join(tmpdir(), "intx-sandboxed-coder-"));
const coder = agent({
  name: "coder",
  instructions: "Write the code asked for, then run it.",
  // What the model is offered; the sidecar's own copy runs them.
  tools: posixTools({ workdir }),
  isolation: {
    spec: {
      command: [
        "bun",
        join(import.meta.dir, "08-a-sandboxed-coding-agent.sidecar.ts"),
      ],
    },
  },
});

await using isolation = createIsolationSubprocess({ workdir });
await using app = testRuntime({
  adapters: { isolation },
  replies: [
    calls("write_file", { path: "hello.ts", content: 'console.log("hello");' }),
    calls("shell", { command: "bun hello.ts" }),
    "It prints hello.",
  ],
});
const run = await app.start(coder, "Write hello.ts and run it.");
const output = await run.output();
const state = await run.state();

console.log(toolResults(state).map(({ name, text }) => `${name}: ${text}`)); // ["write_file: wrote 21 bytes to hello.ts", "shell: hello"]
console.log(state.isolation[0]?.status); // "stopped"
console.log(output); // "It prints hello."

rmSync(workdir, { recursive: true });
