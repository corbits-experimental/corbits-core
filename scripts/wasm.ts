// Builds every WebAssembly module of the examples from its Rust sources
// (examples/rust/<crate>/src) and writes it beside them as <crate>.wasm, so
// the examples run on a machine without cargo. With `--check` it writes
// nothing and fails when a committed module is not what its sources build.
//
// A module's bytes do not depend on the machine that builds it. The flags are
// those of .cargo/config.toml, plus paths remapped, since a panic's message
// names the file it was in: the repository's, cargo's registry's, and the
// standard library's, which are local where the rust-src component is
// installed. wasm-rustc.sh names the crates. The build has a target directory
// of its own, so nothing built without these is reused.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const TARGET = "wasm32-unknown-unknown";
const check = process.argv.includes("--check");

interface CargoConfig {
  readonly target: Record<string, { readonly rustflags: readonly string[] }>;
}

function rustc(...args: string[]): string {
  const { stdout, stderr, success } = Bun.spawnSync(["rustc", ...args], {
    cwd: root,
  });
  if (!success) throw new Error(`rustc: ${stderr.toString()}`);
  return stdout.toString().trim();
}

function rustflags(): string[] {
  const text = readFileSync(join(root, ".cargo", "config.toml"), "utf8");
  const config = Bun.TOML.parse(text) as unknown as CargoConfig;
  const cargoHome = process.env["CARGO_HOME"] ?? join(homedir(), ".cargo");
  const std = join(rustc("--print", "sysroot"), "lib/rustlib/src/rust");
  const commit = /^commit-hash: (\w+)$/mu.exec(rustc("-vV"))?.[1];
  if (commit === undefined) throw new Error("rustc -vV names no commit-hash");
  return [
    ...(config.target[TARGET]?.rustflags ?? []),
    `--remap-path-prefix=${root}/=`,
    `--remap-path-prefix=${cargoHome}=/cargo`,
    `--remap-path-prefix=${std}=/rustc/${commit}`,
  ];
}

// A check builds what is committed, Cargo.lock included.
const targetDir = join(root, "target", "wasm");
const cargo = [
  "cargo",
  "build",
  "--release",
  `--target-dir=${targetDir}`,
  ...(check ? ["--locked"] : []),
];
const built = Bun.spawnSync(cargo, {
  cwd: root,
  env: {
    ...process.env,
    CARGO_ENCODED_RUSTFLAGS: rustflags().join("\u001F"),
    RUSTC_WRAPPER: join(import.meta.dir, "wasm-rustc.sh"),
  },
  stdout: "inherit",
  stderr: "inherit",
});
if (built.exitCode !== 0) process.exit(built.exitCode);

const crates = join(root, "examples", "rust");
const stale: string[] = [];
for (const crate of readdirSync(crates).toSorted()) {
  const bytes = readFileSync(
    join(targetDir, TARGET, "release", `${crate}.wasm`),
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
