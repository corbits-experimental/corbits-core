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
import { callTool, runLocal } from "@corbits-experimental/core-local";
import { toolResults } from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";

const workdir = mkdtempSync(join(tmpdir(), "intx-sandboxed-coder-"));
const agent = defineAgent({
  id: "coder",
  systemPrompt: "Write the code asked for, then run it.",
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
const result = await runLocal(agent, {
  input: "Write hello.ts and run it.",
  script: [
    callTool("write_file", {
      path: "hello.ts",
      content: 'console.log("hello");',
    }),
    callTool("shell", { command: "bun hello.ts" }),
    "It prints hello.",
  ],
  ports: { isolation },
});

console.log(
  toolResults(result.state).map(({ name, text }) => `${name}: ${text}`),
); // ["write_file: wrote 21 bytes to hello.ts", "shell: hello"]
console.log(result.state.isolation[0]?.status); // "stopped"
console.log(result.output); // "It prints hello."

rmSync(workdir, { recursive: true });
