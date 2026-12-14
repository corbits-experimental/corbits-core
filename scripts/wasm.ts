// Builds every WebAssembly module of the examples from its Rust sources
// (examples/rust/<crate>/src) and writes it beside them as <crate>.wasm, so
// the examples run on a machine without cargo. With `--check` it writes
// nothing and fails when a committed module is not what its sources build.
//
// The flags are those of .cargo/config.toml, plus paths remapped so a
// module's bytes do not depend on where the repository or cargo's registry
// sits: a panic's message names the file it was in.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const TARGET = "wasm32-unknown-unknown";
const check = process.argv.includes("--check");

interface CargoConfig {
  readonly target: Record<string, { readonly rustflags: readonly string[] }>;
}

function rustflags(): string[] {
  const text = readFileSync(join(root, ".cargo", "config.toml"), "utf8");
  const config = Bun.TOML.parse(text) as unknown as CargoConfig;
  const cargoHome = process.env["CARGO_HOME"] ?? join(homedir(), ".cargo");
  return [
    ...(config.target[TARGET]?.rustflags ?? []),
    `--remap-path-prefix=${root}/=`,
    `--remap-path-prefix=${cargoHome}=/cargo`,
  ];
}

// A check builds what is committed, Cargo.lock included.
const cargo = ["cargo", "build", "--release", ...(check ? ["--locked"] : [])];
const built = Bun.spawnSync(cargo, {
  cwd: root,
  env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: rustflags().join("\u001F") },
  stdout: "inherit",
  stderr: "inherit",
});
if (built.exitCode !== 0) process.exit(built.exitCode);

const crates = join(root, "examples", "rust");
const stale: string[] = [];
for (const crate of readdirSync(crates).toSorted()) {
  const bytes = readFileSync(
    join(root, "target", TARGET, "release", `${crate}.wasm`),
  );
  const committed = join(crates, crate, `${crate}.wasm`);
  if (!check) {
    writeFileSync(committed, bytes);
    console.log(
      `examples/rust/${crate}/${crate}.wasm ${String(bytes.length)} bytes`,
    );
  } else if (!bytes.equals(readFileSync(committed))) {
    stale.push(`examples/rust/${crate}/${crate}.wasm`);
  }
}
if (stale.length > 0) {
  console.error(
    `not what their sources build; run bun run wasm: ${stale.join(", ")}`,
  );
  process.exit(1);
}
