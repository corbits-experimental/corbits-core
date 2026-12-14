// The sidecar of 08-a-sandboxed-coding-agent: a process of its own that runs
// the reference coding tools. The isolation adapter starts it in the agent's
// working directory with only `PATH` in its environment, so its shell sees
// nothing of the process that started it.

import { runSidecar } from "@corbits-experimental/core-adapter-kit";
import { posixTools } from "@corbits-experimental/core-adapter-tools-posix";

await runSidecar({ tools: posixTools({ workdir: process.cwd() }) });
