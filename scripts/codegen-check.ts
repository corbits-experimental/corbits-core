// Checks that the published schema (packages/protocol/schema/
// protocol.schema.json) is one code generators can use: it
// generates the protocol's types with typify (codegen/rust) and
// go-jsonschema (codegen/go), and reads with them every line of every
// golden log, which must write back to the JSON value it was, each number
// spelled as it was, and every parse vector (packages/protocol/src/
// conformance/parse). A valid vector must be accepted; a refused vector the
// generated types accept, or a valid one they write back as another value,
// must be on codegen/allow-list.json, which names each gap a generator
// leaves to hand-written code. A gap opened or closed fails until the list
// says so.
// Not part of `bun run check`: it needs cargo and Go (DEV.md).
// Usage: bun run codegen:check

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

type Verdict = "same" | "equal" | "changed" | "refused";
type Language = "rust" | "go";

// The names of vectors, grouped by the reason the generated types miss them.
type Reasons = Readonly<Record<string, readonly string[]>>;
interface Gaps {
  // Refused vectors the generated types accept.
  readonly accepted: Reasons;
  // Valid vectors they refuse.
  readonly refused: Reasons;
  // Valid vectors they accept and write back as another value.
  readonly changed: Reasons;
}

const root = join(import.meta.dir, "..");
const golden = join(root, "packages/protocol/src/conformance/golden");
const vectors = join(root, "packages/protocol/src/conformance/parse");
const logs = readdirSync(golden)
  .filter((file) => file.endsWith(".jsonl"))
  .toSorted()
  .map((file) => join(golden, file));
const validFile = join(vectors, "valid.jsonl");
const refusedFile = join(vectors, "refused.jsonl");
const allowed = JSON.parse(
  readFileSync(join(root, "codegen/allow-list.json"), "utf8"),
) as Record<Language, Gaps>;

const failures: string[] = [];
check("rust");
check("go");
if (failures.length > 0) {
  for (const failure of failures) console.error(`codegen: ${failure}`);
  process.exit(1);
}

function check(language: Language): void {
  const harness = build(language);
  const verdict = new Map([
    ...verdicts(harness, logs),
    ...verdicts([...harness, "--given"], [validFile, refusedFile]),
  ]);
  const of = (at: string): string => verdict.get(at) ?? "refused\tno verdict";
  const kind = (at: string): Verdict => of(at).split("\t")[0] as Verdict;
  const events = logs.flatMap((log) => lines(log).map(([at]) => at));
  for (const at of events) {
    if (kind(at) !== "same") failures.push(`${language}: ${at} ${of(at)}`);
  }
  const validVectors = named(validFile);
  const validAs = (want: Verdict): string[] =>
    validVectors.flatMap(([at, name]) => (kind(at) === want ? [name] : []));
  const refused = validAs("refused");
  const changed = validAs("changed");
  const refusedVectors = named(refusedFile);
  const accepted = refusedVectors.flatMap(([at, name]) =>
    kind(at) === "refused" ? [] : [name],
  );
  const gaps = allowed[language];
  differ(`${language}: refused vectors it accepts`, gaps.accepted, accepted);
  differ(`${language}: valid vectors it refuses`, gaps.refused, refused);
  differ(
    `${language}: valid vectors it writes back changed`,
    gaps.changed,
    changed,
  );
  console.log(
    `${language}: ${String(events.length)} golden events; ` +
      `${String(validVectors.length)} valid vectors, refused: ${refused.join(", ") || "none"}, ` +
      `written back changed: ${changed.join(", ") || "none"}; ` +
      `${String(refusedVectors.length)} refused vectors, accepted: ${accepted.join(", ") || "none"}`,
  );
}

// Builds each harness and answers the command that runs it.
function build(language: Language): string[] {
  if (language === "rust") {
    const dir = join(root, "codegen/rust");
    // The root's cargo config builds for WebAssembly; the harness runs here.
    const host = /^host: (.+)$/mu.exec(run(["rustc", "-vV"], dir))?.[1] ?? "";
    const target = ["--target", host];
    run(["cargo", "build", "--release", "--locked", ...target], dir);
    return [join(dir, "target", host, "release", "codegen")];
  }
  const dir = join(root, "codegen/go");
  run(["go", "generate", "./protocol"], dir);
  run(["go", "build", "-o", "gen/codegen", "."], dir);
  return [join(dir, "gen/codegen")];
}

function run(cmd: string[], cwd: string): string {
  const done = Bun.spawnSync(cmd, { cwd, stderr: "inherit" });
  if (done.exitCode !== 0) {
    console.error(`codegen: ${cmd.join(" ")} failed in ${cwd}`);
    process.exit(done.exitCode);
  }
  return done.stdout.toString();
}

// The verdict a harness gives each line of `files`, keyed `<file>:<line>`.
function verdicts(harness: string[], files: string[]): Map<string, string> {
  const out = run([...harness, ...files], root);
  return new Map(
    out
      .split("\n")
      .filter(Boolean)
      .map((line): [string, string] => {
        const at = line.indexOf(" ");
        return [line.slice(0, at), line.slice(at + 1)];
      }),
  );
}

// Each line of a file that holds one, keyed as the harnesses key it.
function lines(file: string): [string, string][] {
  return readFileSync(file, "utf8")
    .split("\n")
    .flatMap((line, i): [string, string][] =>
      line.trim() === "" ? [] : [[`${file}:${String(i + 1)}`, line]],
    );
}

// Each vector of a file, keyed as the harnesses key it, by its name.
function named(file: string): [string, string][] {
  return lines(file).map(([at, line]) => [
    at,
    (JSON.parse(line) as { name: string }).name,
  ]);
}

function differ(label: string, reasons: Reasons, got: string[]): void {
  const want = Object.values(reasons).flat();
  const opened = got.filter((name) => !want.includes(name));
  const closed = want.filter((name) => !got.includes(name));
  if (opened.length > 0)
    failures.push(`${label}, not on the list: ${opened.join(", ")}`);
  if (closed.length > 0)
    failures.push(`${label}, on the list but no longer: ${closed.join(", ")}`);
}
