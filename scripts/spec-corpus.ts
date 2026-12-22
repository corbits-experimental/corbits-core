// The corpus as every command sees it: the rule records joined to the
// checks that cite them, the lock, the roles and the conformance manifest,
// and every problem the gate finds in them. Nothing here writes.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { declarationsOf, type Declarations } from "./spec-exports.ts";
import { indexOf, judge, type Index, type Joined } from "./spec-gate.ts";
import { staleness, type Lock } from "./spec-lock.ts";
import {
  readRegistry,
  transitionRules,
  typesOf,
  type Rule,
} from "./spec-records.ts";
import { collectChecks, type Check } from "./spec-scan.ts";
import { shapeProblems } from "./spec-shape.ts";

export const CONFORMANCE = "packages/protocol/src/conformance";

export interface RoleEntry {
  role: string;
  title: string;
  paths: string[];
  run: string[];
}

export interface PackageEntry {
  package: string;
  title: string;
  // The record directories whose reference rules are this package's.
  dirs: string[];
  paths: string[];
  run: string[];
}

export interface Roles {
  roles: RoleEntry[];
  packages: PackageEntry[];
}

export interface ManifestFile {
  path: string;
  family: string;
  schemas: string[];
  subject?: string;
  requires?: string[];
}

export interface Corpus {
  root: string;
  rules: Rule[];
  index: Index;
  titles: Map<string, string>;
  checks: Check[];
  joined: Joined;
  declared: Declarations;
  lock: Lock;
  roles: Roles;
  manifest: { protocol: string; files: ManifestFile[] };
  problems: string[];
  stale: string[];
  hash: string;
}

const read = (root: string, path: string): string =>
  existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : "";
const json = <T>(root: string, path: string, empty: T): T =>
  (JSON.parse(read(root, path) || "null") as T | null) ?? empty;

export function retiredOf(root: string): Set<string> {
  return new Set(
    read(root, "spec/retired.txt")
      .split("\n")
      .map((line) => line.split(/\s+/u)[0] ?? "")
      .filter((id) => id !== "" && !id.startsWith("#")),
  );
}

// Each sentence that may cite a rule as `r[id]`, and where it is.
function textsOf(rules: readonly Rule[]): { where: string; text: string }[] {
  return rules.flatMap((rule) => {
    const where = `${rule.file}: r[${rule.id}]`;
    const said = [
      rule.says,
      rule.why,
      rule.unchecked,
      rule.unobservable,
      ...(rule.table?.rows.flat() ?? []),
    ];
    for (const step of rule.steps ?? []) {
      said.push(step.does);
      for (const exit of step.exits ?? [])
        if ("when" in exit) said.push(exit.when);
    }
    for (const one of rule.cases ?? [])
      said.push(one.when, one.answer, one.message, one.why, one.unchecked);
    return said.flatMap((text) => (text ? [{ where, text }] : []));
  });
}

export function loadCorpus(root: string): Corpus {
  const registry = readRegistry(root);
  const rules = [...registry.rules, ...transitionRules(root)];
  const retired = retiredOf(root);
  const checks = collectChecks(root);
  const joined = judge(rules, checks, retired, textsOf(rules));
  const index = indexOf(rules, retired);
  const declared = declarationsOf(root);
  const problems = [...registry.problems, ...joined.problems];
  for (const rule of rules) {
    for (const name of typesOf(rule)) {
      if (!declared(name))
        problems.push(
          `${rule.file}: r[${rule.id}] names the type ${name}, which the protocol does not export`,
        );
    }
  }
  problems.push(...shapeProblems(root, rules, index, checks));
  const lock = json<Lock>(root, "spec/lock.json", {});
  const stale = staleness(rules, joined, lock);
  const records = rules.map((rule) => JSON.stringify(rule)).join("\n");
  return {
    root,
    rules,
    index,
    titles: registry.titles,
    checks,
    joined,
    declared,
    lock,
    roles: json<Roles>(root, "spec/roles.json", { roles: [], packages: [] }),
    manifest: json(root, `${CONFORMANCE}/manifest.json`, {
      protocol: "",
      files: [],
    }),
    problems,
    stale,
    hash: new Bun.CryptoHasher("sha256")
      .update(records)
      .digest("hex")
      .slice(0, 8),
  };
}

export const checksOf = (corpus: Corpus, id: string): Check[] =>
  corpus.joined.checksOf.get(id) ?? [];

// What a rule is checked by, best first: language-neutral data, the type
// that states it, TypeScript alone, or nothing; or that nothing can check it.
export type Grade = "rows" | "types" | "ts" | "unchecked" | "unobservable";

export function gradeOf(corpus: Corpus, rule: Rule): Grade {
  const checks = checksOf(corpus, rule.id);
  if (checks.some((c) => c.kind === "row" || c.kind === "scenario"))
    return "rows";
  if (rule.unobservable !== undefined) return "unobservable";
  if (rule.type !== undefined) return "types";
  if (checks.some((c) => c.kind === "suite" || c.kind === "test")) return "ts";
  return "unchecked";
}

// The rules every implementation must keep that a check could show.
export const observable = (rule: Rule): boolean =>
  rule.binds === "protocol" &&
  rule.level === "must" &&
  rule.unobservable === undefined;

// Those no data row shows yet: what spec/owed.txt lists.
export const owedOf = (corpus: Corpus): string[] =>
  corpus.rules
    .filter((rule) => observable(rule) && gradeOf(corpus, rule) !== "rows")
    .map((rule) => rule.id)
    .toSorted();

// The rows citing `cite` (an id, or `id#key`), data files in manifest
// order first.
export function rowsOf(corpus: Corpus, cite: string): Check[] {
  const [id = "", key] = cite.split("#");
  const rule = corpus.index.rules.get(id);
  if (!rule) return [];
  const order = new Map(
    corpus.manifest.files.map((file, i) => [`${CONFORMANCE}/${file.path}`, i]),
  );
  const rank = (check: Check): number =>
    order.get(check.file) ?? corpus.manifest.files.length;
  const names = new Set([rule.id, ...(rule.was ?? [])]);
  return checksOf(corpus, rule.id)
    .filter((check) => check.kind === "row" || check.kind === "scenario")
    .filter(
      (check) =>
        key === undefined ||
        check.cites.some((one) => {
          const [named = "", part] = one.split("#");
          return names.has(named) && part === key;
        }),
    )
    .toSorted((a, b) => rank(a) - rank(b));
}

const PURE = new Set(["pure"]);

// The one inline example of a rule or a case: the first pure row in
// manifest order that cites it and whose `{ given, answer }`, as JSON, is
// at most 400 characters.
export function exampleOf(
  corpus: Corpus,
  cite: string,
  limit = 400,
): { at: string; text: string } | undefined {
  const pure = new Set(
    corpus.manifest.files
      .filter((file) => PURE.has(file.family))
      .map((file) => `${CONFORMANCE}/${file.path}`),
  );
  for (const check of rowsOf(corpus, cite)) {
    if (!pure.has(check.file) || !check.value) continue;
    const { given, answer } = check.value;
    const text = JSON.stringify({ given, answer });
    const at = `${check.file.slice(CONFORMANCE.length + 1)}#${check.identity.split("#").at(-1)}`;
    if (text.length <= limit) return { at, text };
  }
  return undefined;
}
