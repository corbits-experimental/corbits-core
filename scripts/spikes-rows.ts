// Runs the protocol's language-neutral rows on the implementations in other
// languages, Core in Rust (rust/corbits-core) and the spikes in Go and C++:
// builds each one's testee, asks it every row, conversation and
// executor scenario through the same runner as the reference
// (packages/protocol/scripts/rows.ts), and prints what passed. A row that
// fails, or that is skipped without spikes/unsupported.json, or its
// own unsupported.json, naming its family, fails the check, and so does a
// name there that skips nothing.
// Not part of `bun run check`: it needs Go, cargo and CMake (DEV.md), and a
// language whose compiler is absent is skipped, said so.
// Usage: bun run conformance:spikes [go] [rust] [cpp]

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

interface Implementation {
  readonly dir: string;
  readonly compiler: string;
  // The build, given where a testee may be written, and the testee it makes.
  // Its commands run one after another, in its folder.
  readonly build: (out: string) => readonly (readonly string[])[];
  readonly testee: (out: string) => string;
}

interface Row {
  readonly row: string;
  readonly result: "pass" | "fail" | "skipped";
}

const root = join(import.meta.dir, "..");
const rust = join(root, "rust/corbits-core");

const implementations: Readonly<Record<string, Implementation>> = {
  go: {
    dir: join(root, "spikes/go"),
    compiler: "go",
    build: (out) => [["go", "build", "-o", join(out, "go"), "./cmd/testee"]],
    testee: (out) => join(out, "go"),
  },
  rust: {
    dir: rust,
    compiler: "cargo",
    build: () => [
      ["cargo", "build", "--quiet", "--release", "--bin", "testee"],
    ],
    // Its .cargo/config.toml names the host as the target, and cargo then
    // builds into a folder of that name.
    testee: () => {
      const host = Bun.spawnSync(["rustc", "--print", "host-tuple"]).stdout;
      const target = host.toString().trim();
      return join(rust, "target", target, "release/testee");
    },
  },
  cpp: {
    dir: join(root, "spikes/cpp"),
    compiler: "cmake",
    build: () => [
      ["cmake", "--preset", "dev", "--log-level=WARNING"],
      ["cmake", "--build", "--preset", "dev", "--target", "testee"],
    ],
    testee: () => join(root, "spikes/cpp/build/dev/testee/testee"),
  },
};

// Each flag of the runner, and the argument that makes a testee answer it.
const MODES = [
  ["--testee", "rows"],
  ["--conversations", "conversations"],
  ["--executor", "executor"],
] as const;

// The families a file names as out of scope, by why; none without the file.
function familiesOf(path: string): string[] {
  if (!existsSync(path)) return [];
  const reasons = JSON.parse(readFileSync(path, "utf8")) as Record<
    string,
    string[]
  >;
  return Object.values(reasons).flat();
}

const shared = familiesOf(join(root, "spikes/unsupported.json"));

function run(command: readonly string[], cwd: string): Promise<string> {
  const child = Bun.spawn([...command], { cwd, stderr: "inherit" });
  return new Response(child.stdout).text();
}

// What is wrong with a report's rows, nothing for one that holds.
function wrong(rows: readonly Row[], unsupported: readonly string[]): string[] {
  if (rows.length === 0) return ["the runner reported no row"];
  const covers = (family: string) => (r: Row) => r.row.startsWith(family);
  return [
    ...rows.filter((r) => r.result === "fail").map((r) => `failed ${r.row}`),
    ...rows
      .filter((r) => r.result === "skipped")
      .filter((r) => !unsupported.some((family) => covers(family)(r)))
      .map((r) => `skipped ${r.row}, which no unsupported.json names`),
    ...unsupported
      .filter((f) => !rows.some((r) => r.result === "skipped" && covers(f)(r)))
      .map((f) => `an unsupported.json names ${f}, and no row is skipped`),
  ];
}

async function builds(
  commands: readonly (readonly string[])[],
  cwd: string,
): Promise<boolean> {
  const [first, ...rest] = commands;
  if (first === undefined) return true;
  const child = Bun.spawn([...first], { cwd, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code === 0) return builds(rest, cwd);
  console.log(out + err);
  return false;
}

async function check(
  name: string,
  implementation: Implementation,
  out: string,
): Promise<number> {
  const { dir, compiler } = implementation;
  if (Bun.which(compiler) === null) {
    console.log(`${name}: not run, ${compiler} is not installed`);
    return 0;
  }
  if (!(await builds(implementation.build(out), dir))) {
    console.log(`${name}: does not build`);
    return 1;
  }
  const testee = implementation.testee(out);
  if (!existsSync(testee)) {
    console.log(`${name}: its build left no testee at ${testee}`);
    return 1;
  }
  const runner = ["bun", "packages/protocol/scripts/rows.ts"];
  const flags = MODES.flatMap(([flag, mode]) => [flag, `'${testee}' ${mode}`]);
  const report = await run([...runner, ...flags], root);
  const rows = report
    .split("\n")
    .filter((line) => line.startsWith('{"row"'))
    .map((line) => JSON.parse(line) as Row);
  const count = (result: Row["result"]): number =>
    rows.filter((r) => r.result === result).length;
  const own = familiesOf(join(dir, "unsupported.json"));
  const problems = wrong(rows, [...shared, ...own]);
  console.log(
    `${name}: ${String(count("pass"))} pass, ${String(count("fail"))} fail, ${String(count("skipped"))} out of its scope`,
  );
  for (const problem of problems) console.log(`  ${problem}`);
  return problems.length;
}

const asked = process.argv.slice(2);
const names = asked.length > 0 ? asked : Object.keys(implementations);
const out = mkdtempSync(join(tmpdir(), "spikes-rows-"));
try {
  const problems = await Promise.all(
    names.map((name) => {
      const implementation = implementations[name];
      if (implementation === undefined)
        throw new Error(`no implementation in ${name}`);
      return check(name, implementation, out);
    }),
  );
  if (problems.some((n) => n > 0)) process.exitCode = 1;
} finally {
  rmSync(out, { recursive: true });
}
