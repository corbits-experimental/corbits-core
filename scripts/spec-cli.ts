// The agents' view of the rules: each query reads the records and rows,
// never the generated pages. `show` prints one rule in full; `for`, `role`,
// `ls` and `grep` one line per rule; `rows` the rows citing a rule;
// `impact` what a change to a rule or a file reaches.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { codeOf } from "./spec-gate.ts";
import { checksOf, CONFORMANCE, rowsOf, type Corpus } from "./spec-corpus.ts";
import { lineOf, objectOf, plain, type Printed } from "./spec-out.ts";
import { PAGES, pageOf } from "./spec-pages.ts";
import { rolesOf, typesOf, type Rule } from "./spec-records.ts";
import type { Check } from "./spec-scan.ts";

const lines = (corpus: Corpus, rules: Rule[], narrow: string): Printed => ({
  blocks: rules.map((rule) => [lineOf(corpus, rule)]),
  objects: rules.map((rule) => objectOf(corpus, rule)),
  narrow,
});

const compact = (check: Check): string => {
  const { given, answer, steps } = check.value ?? {};
  const body = JSON.stringify(steps ? { given, steps } : { given, answer });
  const at = check.file.startsWith(CONFORMANCE)
    ? check.file.slice(CONFORMANCE.length + 1)
    : check.file;
  const key = check.identity.slice(check.file.length + 1);
  const cut = body.length > 300 ? `${body.slice(0, 300)}…` : body;
  return `  ${at}#${key}  ${cut}`;
};

// The rules a rule names in its prose, steps or `throughout`, and those
// that name it.
function relatedOf(corpus: Corpus, rule: Rule): string[] {
  const named = (one: Rule): string[] => {
    const text = JSON.stringify([one.says, one.why, one.cases, one.steps]);
    const cited = [...text.matchAll(/r\[([^\]#]+)/gu)].map(([, id]) => id);
    const steps = (one.steps ?? []).flatMap((step) =>
      (step.rules ?? []).concat(
        (step.exits ?? []).flatMap((exit) => ("use" in exit ? [exit.use] : [])),
      ),
    );
    return [...cited, ...steps, ...(one.throughout ?? [])].flatMap(
      (id) => corpus.index.rules.get(id ?? "")?.id ?? [],
    );
  };
  const out = new Set(named(rule));
  for (const other of corpus.rules)
    if (other !== rule && named(other).includes(rule.id)) out.add(other.id);
  out.delete(rule.id);
  return [...out];
}

function statementOf(rule: Rule, key?: string): string[] {
  const out: string[] = [];
  const width = Math.max(0, ...(rule.cases ?? []).map((c) => c.key.length));
  (rule.cases ?? []).forEach((one, i) => {
    const mark = one.key === key ? ">" : " ";
    const n = rule.ordered ? `${i + 1} ` : "";
    const code = codeOf(one) ? ` [${codeOf(one)}]` : "";
    out.push(
      `${mark} ${n}${one.key.padEnd(width)}  ${plain(one.when)} -> ${plain(one.answer ?? "")}${code}`,
    );
  });
  (rule.steps ?? []).forEach((step, i) => {
    const mark = step.key === key ? ">" : " ";
    out.push(`${mark} ${i + 1}. ${step.key}: ${plain(step.does ?? "")}`);
    if (step.rules) out.push(`     rules: ${step.rules.join(", ")}`);
    for (const exit of step.exits ?? []) {
      if ("use" in exit) {
        const except = exit.except ? ` except ${exit.except.join(", ")}` : "";
        out.push(`     exits: the cases of ${exit.use}${except}`);
      } else {
        const code = exit.code ? ` [${exit.code}]` : "";
        out.push(
          `     exit ${exit.key}: ${plain(exit.when)} -> ${exit.answer}${code}`,
        );
      }
    }
  });
  if (rule.throughout) out.push(`throughout: ${rule.throughout.join(", ")}`);
  for (const row of rule.table?.rows ?? []) out.push(`  ${row.join(" | ")}`);
  if (rule.code) out.push(...rule.code.text.split("\n").map((l) => `  ${l}`));
  return out;
}

export function show(corpus: Corpus, cite: string): Printed {
  const [id = "", key] = cite.split("#");
  const rule = corpus.index.rules.get(id);
  if (!rule) return { blocks: [[`no rule ${id}`]], narrow: "" };
  const checks = checksOf(corpus, rule.id);
  const head = [
    lineOf(corpus, rule),
    ...statementOf(rule, key),
    ...(typesOf(rule).length > 0
      ? [`stated by: ${typesOf(rule).join(", ")}`]
      : []),
    ...(rule.why ? [`why: ${plain(rule.why)}`] : []),
    ...(rule.unchecked ? [`unchecked: ${plain(rule.unchecked)}`] : []),
    ...(rule.unobservable ? [`unobservable: ${plain(rule.unobservable)}`] : []),
    ...(rule.was ? [`was: ${rule.was.join(", ")}`] : []),
  ];
  const kinds = ["row", "scenario", "suite", "test", "guide"];
  const sorted = checks.toSorted(
    (a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind),
  );
  const listed = sorted
    .slice(0, 8)
    .map((c) => `  ${c.kind} ${c.identity}${c.name ? ` (${c.name})` : ""}`);
  if (sorted.length > 8) listed.push(`  and ${sorted.length - 8} more`);
  const shownRows = rowsOf(corpus, cite)
    .slice(0, 2)
    .map((c) => compact(c));
  const related = relatedOf(corpus, rule);
  const run = runsOf(corpus, rule);
  return {
    blocks: [
      head,
      [`checks: ${checks.length === 0 ? "none" : ""}`, ...listed],
      [`rows: ${shownRows.length === 0 ? "none" : ""}`, ...shownRows],
      ...(related.length > 0 ? [[`related: ${related.join(", ")}`]] : []),
      [`page: ${PAGES}/${pageOf(corpus, rule)}#${rule.id}`],
      ...(run.length > 0 ? [[`run: ${run.join("; ")}`]] : []),
    ],
    objects: [
      {
        ...objectOf(corpus, rule),
        checks: checks.map((c) => c.identity),
        related,
      },
    ],
    narrow: "everything shown is one rule",
  };
}

function runsOf(corpus: Corpus, rule: Rule): string[] {
  const roles = rolesOf(rule);
  const entries =
    rule.binds === "reference"
      ? corpus.roles.packages.filter((one) => one.dirs.includes(rule.dir))
      : corpus.roles.roles.filter((one) => roles.includes(one.role));
  return [...new Set(entries.flatMap((one) => one.run))];
}

const under = (path: string) => (file: string) =>
  file === path || file.startsWith(`${path.replace(/\/$/u, "")}/`);

// The ids of the rules the checks under `path` cite.
function citedIn(corpus: Corpus, path: string): Set<string> {
  const ids = new Set<string>();
  for (const check of corpus.checks) {
    if (!under(path)(check.file)) continue;
    for (const cite of check.cites.concat(check.older)) {
      const rule = corpus.index.rules.get(cite.split("#")[0] ?? "");
      if (rule) ids.add(rule.id);
    }
  }
  return ids;
}

export function forPath(corpus: Corpus, path: string): Printed {
  const matches = (globs: string[]): boolean =>
    globs.some((glob) => new Bun.Glob(glob).match(path));
  const roles = corpus.roles.roles.filter((one) => matches(one.paths));
  const packages = corpus.roles.packages.filter((one) => matches(one.paths));
  const names = roles.map((one) => one.role);
  const dirs = new Set(packages.flatMap((one) => one.dirs));
  const cited = citedIn(corpus, path);
  const rules = corpus.rules.filter(
    (rule) =>
      cited.has(rule.id) ||
      (rule.binds === "protocol" &&
        rolesOf(rule).some((r) => names.includes(r))) ||
      (rule.binds === "reference" && dirs.has(rule.dir)),
  );
  // The path's own roles first, in the order matched, reference last.
  const rank = (rule: Rule): number =>
    rule.binds === "reference"
      ? names.length + 1
      : Math.min(
          names.length,
          ...rolesOf(rule)
            .map((r) => names.indexOf(r))
            .filter((i) => i >= 0),
        );
  rules.sort((a, b) => rank(a) - rank(b));
  const run = [...new Set([...roles, ...packages].flatMap((one) => one.run))];
  const head = [
    `${path}: roles ${names.join(", ") || "none"}; packages ${packages.map((p) => p.package).join(", ") || "none"}; ${cited.size} rule(s) cited by checks here`,
    ...(run.length > 0 ? [`run: ${run.join("; ")}`] : []),
  ];
  const listed = lines(
    corpus,
    rules,
    "narrow with `spec ls <prefix>` or `spec role <role>`",
  );
  return { ...listed, blocks: [head, ...listed.blocks] };
}

export function role(corpus: Corpus, name: string): Printed {
  const rules = corpus.rules.filter((rule) => rolesOf(rule).includes(name));
  return lines(corpus, rules, "narrow with `spec ls <prefix>`");
}

export function ls(corpus: Corpus, prefix: string): Printed {
  const rules = corpus.rules.filter((rule) => rule.id.startsWith(prefix));
  return lines(corpus, rules, "give a longer prefix");
}

export function grep(corpus: Corpus, pattern: string): Printed {
  const re = new RegExp(pattern, "iu");
  const rules = corpus.rules.filter((rule) =>
    re.test(JSON.stringify([rule.id, rule.says, rule.cases, rule.why])),
  );
  const shown = lines(corpus, rules.slice(0, 40), "give a narrower pattern");
  if (rules.length > 40)
    shown.blocks.push([
      `… ${rules.length - 40} more match; give a narrower pattern`,
    ]);
  return shown;
}

export function rows(corpus: Corpus, cite: string): Printed {
  const found = rowsOf(corpus, cite);
  const blocks = found.slice(0, 5).map((check) => [compact(check)]);
  if (found.length > 5)
    blocks.push([`… ${found.length - 5} more rows cite ${cite}`]);
  return {
    blocks: blocks.length > 0 ? blocks : [[`no row cites ${cite}`]],
    objects: found.slice(0, 5).map((check) => check.value ?? {}),
    narrow: "cite a case as id#key",
  };
}

export function impact(corpus: Corpus, target: string): Printed {
  const rule = corpus.index.rules.get(target.split("#")[0] ?? "");
  if (!rule) {
    const checks = corpus.checks.filter((check) => under(target)(check.file));
    const ids = citedIn(corpus, target);
    const shown = lines(
      corpus,
      corpus.rules.filter((r) => ids.has(r.id)),
      "name one rule",
    );
    const head = [
      `${target}: ${checks.length} check(s) citing ${ids.size} rule(s)`,
    ];
    return { ...shown, blocks: [head, ...shown.blocks] };
  }
  const users = typeUsers(corpus, typesOf(rule));
  const checks = checksOf(corpus, rule.id);
  const related = relatedOf(corpus, rule);
  const run = runsOf(corpus, rule);
  return {
    blocks: [
      [lineOf(corpus, rule)],
      [`rules naming it or named by it: ${related.join(", ") || "none"}`],
      [`files using its types: ${users.join(", ") || "none"}`],
      [
        `checks citing it (${checks.length}):`,
        ...new Set(checks.map((c) => `  ${c.file}`)),
      ],
      [
        `run: ${run.join("; ") || "bun test"}`,
        `then: bun run spec confirm ${rule.id}`,
      ],
    ],
    objects: [
      { id: rule.id, related, users, checks: checks.map((c) => c.identity) },
    ],
    narrow: "everything shown is one rule",
  };
}

function typeUsers(corpus: Corpus, types: string[]): string[] {
  if (types.length === 0) return [];
  const word = new RegExp(`\\b(?:${types.join("|")})\\b`, "u");
  const files = new Bun.Glob("{packages,apps,tests}/**/src/**/*.ts").scanSync({
    cwd: corpus.root,
  });
  return [...files]
    .filter((file) => !file.includes("node_modules"))
    .filter((file) => word.test(readFileSync(join(corpus.root, file), "utf8")))
    .toSorted();
}
