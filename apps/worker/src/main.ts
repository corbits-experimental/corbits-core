// `bun src/main.ts`, configured by environment variables (README.md).
// SIGTERM drains: no new claims, running cycles finish (or are cut off after
// 30 s), then the adapters that own processes are disposed.

import { createWorkerApp } from "./index.ts";

await using worker = await createWorkerApp(process.env);
process.once("SIGTERM", () => {
  void worker[Symbol.asyncDispose]();
});
await worker.stopped;
