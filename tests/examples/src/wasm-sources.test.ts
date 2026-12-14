// The examples load WebAssembly modules committed beside their Rust sources
// (examples/rust/<crate>), so they run on a machine without cargo. Where
// cargo is, this builds them again and checks the committed bytes are what
// their sources make.

import { expect, test } from "bun:test";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..", "..");

if (Bun.which("cargo") === null) {
  test.skip("examples/rust: install cargo to check the modules against their sources", () => {});
} else {
  test("every committed module is what its Rust sources build", async () => {
    const check = Bun.spawn(["bun", "run", "wasm", "--check"], {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stderr, exitCode] = await Promise.all([
      new Response(check.stderr).text(),
      check.exited,
    ]);
    expect(exitCode === 0 ? "ok" : stderr).toBe("ok");
  }, 600_000);
}
