// The rule records, and everything read from them. Agents ask this, never
// the generated pages.
//
// Usage: bun scripts/spec.ts <command> [args] [--json] [--all] [--root <dir>]
//   build                 write the pages under .ai/docs/spec
//   check [--touched]     the gate; --touched reports only what files
//                         changed since HEAD touch
//   show <id>[#key]       one rule in full
//   for <path>            the roles a path implements, what to run, its rules
//   role <role>           one line per rule binding the role
//   ls <prefix>           one line per rule under an id prefix
//   grep <regex>          rules whose id, statement, cases or why match
//   rows <id>[#key]       the rows citing a rule
//   impact <id|path>      what a change to a rule or a file reaches
//   confirm <id|prefix.|*>...  re-confirm stale citations in spec/lock.json
//   rename <old> <new>    rename a rule, keep the old id, rewrite citations

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { format, resolveConfig } from "prettier";
import * as query from "./spec-cli.ts";
import {
  corpusPages,
  owedProblems,
  pruneOwed,
  shareLine,
  subjectProblems,
} from "./spec-conformance.ts";
import { loadCorpus, type Corpus } from "./spec-corpus.ts";
import { confirm } from "./spec-lock.ts";
import { footer, print, type Printed } from "./spec-out.ts";
import { PAGES, guideProblems, renderPages } from "./spec-pages.ts";
import { rename } from "./spec-rename.ts";

const argv = process.argv.slice(2);
const flag = (name: string): boolean => argv.includes(name);
const rootAt = argv.indexOf("--root");
const root = resolve(
  rootAt >= 0 ? (argv[rootAt + 1] ?? ".") : join(import.meta.dir, ".."),
);
const [command = "check", ...args] = argv.filter(
  (arg, i) => !arg.startsWith("--") && (rootAt < 0 || i !== rootAt + 1),
);

async function formatted(path: string, text: string): Promise<string> {
  return format(text, { ...(await resolveConfig(path)), filepath: path });
}

// Every page as it should read, by its path in the repository.
async function pagesOf(corpus: Corpus): Promise<Map<string, string>> {
  const pages = new Map([...renderPages(corpus), ...corpusPages(corpus)]);
  const done = [...pages].map(async ([page, text]) => {
    const path = join(PAGES, page);
    return [path, await formatted(join(root, path), text)] as const;
  });
  return new Map(await Promise.all(done));
}

const written = (dir: string): string[] =>
  existsSync(join(root, dir))
    ? readdirSync(join(root, dir), { recursive: true, encoding: "utf8" })
        .filter((name) => name.endsWith(".md"))
        .map((name) => join(dir, name))
    : [];

async function build(corpus: Corpus): Promise<void> {
  const pages = await pagesOf(corpus);
  for (const stray of written(PAGES))
    if (!pages.has(stray)) rmSync(join(root, stray));
  for (const [path, text] of pages) {
    const at = join(root, path);
    if (existsSync(at) && readFileSync(at, "utf8") === text) continue;
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, text);
  }
  pruneOwed(corpus);
  console.log(`spec: wrote ${pages.size} pages; ${shareLine(corpus)}`);
}

// Files changed since HEAD, and the ids their records hold.
function touched(): string[] {
  const listed = Bun.spawnSync(["git", "status", "--porcelain"], { cwd: root });
  return listed.stdout
    .toString()
    .split("\n")
    .map((line) => line.slice(3).trim())
    .filter(Boolean);
}

async function check(corpus: Corpus): Promise<void> {
  const problems = [
    ...corpus.problems,
    ...corpus.stale,
    ...owedProblems(corpus),
    ...subjectProblems(corpus),
  ];
  const pages = await pagesOf(corpus);
  for (const [path, text] of pages) {
    const at = join(root, path);
    if (!existsSync(at) || readFileSync(at, "utf8") !== text)
      problems.push(
        `${path}: differs from what it is built from; run \`bun run spec build\``,
      );
  }
  problems.push(...guideProblems(corpus, root));
  for (const stray of written(PAGES))
    if (!pages.has(stray))
      problems.push(
        `${stray}: no rule prints here; run \`bun run spec build\``,
      );
  let shown = problems;
  if (flag("--touched")) {
    const files = touched();
    const ids = corpus.rules
      .filter((r) => files.includes(r.file))
      .map((r) => `r[${r.id}]`);
    shown = problems.filter(
      (p) =>
        files.some((f) => p.includes(f)) || ids.some((id) => p.includes(id)),
    );
  }
  for (const problem of shown) console.error(`spec: ${problem}`);
  console.log(`spec: ${shown.length} problem(s); ${shareLine(corpus)}`);
  console.log(footer(corpus));
  if (shown.length > 0) process.exit(1);
}

async function writeLock(corpus: Corpus, patterns: string[]): Promise<void> {
  const path = join(root, "spec", "lock.json");
  const lock = confirm(corpus.rules, corpus.joined, corpus.lock, patterns);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, await formatted(path, JSON.stringify(lock)));
}

const QUERIES: Record<string, (corpus: Corpus, arg: string) => Printed> = {
  show: query.show,
  for: query.forPath,
  role: query.role,
  ls: query.ls,
  grep: query.grep,
  rows: query.rows,
  impact: query.impact,
};

const corpus = loadCorpus(root);
const asked = QUERIES[command];
if (asked) {
  print(corpus, asked(corpus, args[0] ?? ""), {
    json: flag("--json"),
    all: flag("--all"),
  });
} else if (command === "build") {
  await build(corpus);
} else if (command === "check") {
  await check(corpus);
} else if (command === "confirm" && args.length > 0) {
  await writeLock(corpus, args);
  console.log(`spec: confirmed ${args.join(" ")}`);
} else if (command === "rename" && args.length === 2) {
  const said = rename(corpus, args[0] ?? "", args[1] ?? "");
  const path = join(root, "spec", "lock.json");
  writeFileSync(path, await formatted(path, readFileSync(path, "utf8")));
  console.log(said.join("\n"));
} else {
  console.error("spec: unknown command; see the top of scripts/spec.ts");
  process.exit(2);
}
