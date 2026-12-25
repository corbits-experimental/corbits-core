import { expect, test } from "bun:test";
import { join } from "node:path";

const path = (file: string): string =>
  JSON.stringify(join(import.meta.dir, file));

// Starts a language server, stops it and is then done; prints how long it
// stayed up after.
const STOP_AND_EXIT = `
  import { startServer } from ${path("../internal/server.ts")};
  const command = [process.execPath, ${path("fake-lsp-server.ts")}, "ok"];
  const server = await startServer(command, process.cwd(), 5000);
  await server.shutdown();
  const from = performance.now();
  process.on("exit", () => console.log(performance.now() - from));
`;

test("a language server that exits when told leaves no timer of its grace that keeps the process up", async () => {
  const program = [process.execPath, "-e", STOP_AND_EXIT];
  const proc = Bun.spawn(program, { stdout: "pipe" });
  const stayedMs = await proc.stdout.text();
  expect(await proc.exited).toBe(0);
  expect(stayedMs).not.toBe("");
  expect(Number(stayedMs)).toBeLessThan(500);
});
