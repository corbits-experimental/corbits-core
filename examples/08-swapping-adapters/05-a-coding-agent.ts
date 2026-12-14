// A coding agent. `tools-posix` is a tools port adapter that gives the
// agent files, a shell and git inside one directory, and the agent offers
// the model whatever that port lists. The access policy lets it read and
// write freely but asks a person before any shell command. So the run waits
// at an approval gate until someone says yes.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAccessStatic } from "@corbits-experimental/core-adapter-access-static";
import { createToolsPosix } from "@corbits-experimental/core-adapter-tools-posix";
import { callTool, createLocalRuntime } from "@corbits-experimental/core-local";
import { toolResults } from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";

const workdir = mkdtempSync(join(tmpdir(), "intx-coder-"));
const agent = defineAgent({
  id: "coder",
  systemPrompt: "Write the code asked for, then run it.",
});

await using runtime = createLocalRuntime({
  ports: {
    tools: createToolsPosix({ workdir }),
    access: createAccessStatic({
      rules: [
        { action: "tool:shell", resource: "*", decision: "ask" },
        { action: "*", resource: "*", decision: "allow" },
      ],
    }),
  },
  script: [
    callTool("write_file", {
      path: "hello.ts",
      content: 'console.log("hello");',
    }),
    callTool("shell", { command: "bun hello.ts" }),
    "It prints hello.",
  ],
});

const {
  runId,
  gates: [shellGate],
} = await runtime.run(agent, { input: "Write hello.ts and run it." });
console.log(shellGate?.call?.arguments); // {"command": "bun hello.ts"}
await runtime.answer(shellGate, { decision: "approved" });
const finished = await runtime.run(runId);

console.log(
  toolResults(finished.state).map(({ name, text }) => `${name}: ${text}`),
); // ["write_file: wrote 21 bytes to hello.ts", "shell: hello"]
console.log(finished.output); // "It prints hello."

rmSync(workdir, { recursive: true });
