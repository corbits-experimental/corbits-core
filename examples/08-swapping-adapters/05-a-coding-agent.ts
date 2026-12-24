// A coding agent. `tools-posix` is a tools port adapter that gives the
// agent files, a shell and git inside one directory, and the agent offers
// the model whatever that port lists. These tools are not written here, so
// there is no `approve` to put on them. An access policy speaks of them by
// name instead: it lets the agent read and write freely but asks a person
// before any shell command. So the run waits at a gate until someone says
// yes.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAccessStatic } from "@corbits-experimental/core-adapter-access-static";
import { createToolsPosix } from "@corbits-experimental/core-adapter-tools-posix";
import { agent, toolResults } from "@corbits-experimental/core";
import { calls, testRuntime } from "@corbits-experimental/core/testing";

const workdir = mkdtempSync(join(tmpdir(), "intx-coder-"));
const coder = agent({
  name: "coder",
  instructions: "Write the code asked for, then run it.",
  tools: "port",
});

await using app = testRuntime({
  adapters: { tools: createToolsPosix({ workdir }) },
  access: createAccessStatic({
    rules: [
      { action: "tool:shell", resource: "*", decision: "ask" },
      { action: "*", resource: "*", decision: "allow" },
    ],
  }),
  replies: [
    calls("write_file", { path: "hello.ts", content: 'console.log("hello");' }),
    calls("shell", { command: "bun hello.ts" }),
    "It prints hello.",
  ],
});

const run = await app.start(coder, "Write hello.ts and run it.");
const shellGate = await run.gate("shell");
console.log(shellGate.call?.input); // {"command": "bun hello.ts"}
await shellGate.approve();
const output = await run.output();

console.log(
  toolResults(await run.state()).map(({ name, text }) => `${name}: ${text}`),
); // ["write_file: wrote 21 bytes to hello.ts", "shell: hello"]
console.log(output); // "It prints hello."

rmSync(workdir, { recursive: true });
