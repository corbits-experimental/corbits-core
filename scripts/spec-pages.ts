// The generated pages under .ai/docs/spec: a rule prints in full on exactly
// one page, and anywhere else as one line linking there.
//   roles/<role>.md        every `binds: protocol` rule of one role
//   common/<area>.md       protocol rules that bind every role (`any`)
//   reference/<package>.md `binds: reference` rules, facts of this
//                          TypeScript implementation only
// A page opens with its contents, then its procedures (rules with steps),
// each with the rules it places under their step, then every other rule
// by area. The anchor of a rule is its id.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import {
  ruleBlock,
  ruleLink,
  ruleLine,
  stepList,
  table,
  type Linker,
} from "./spec-blocks.ts";
import type { Corpus } from "./spec-corpus.ts";
import { PORT_ROLES, rolesOf, type Rule } from "./spec-records.ts";
import { GUIDE, guideLinks } from "./spec-scan.ts";

export const PAGES = ".ai/docs/spec";
export const BANNER = "Generated from the rule records. Do not edit.";

export function pageOf(corpus: Corpus, rule: Rule): string {
  if (rule.binds === "reference") {
    const found = corpus.roles.packages.find((one) =>
      one.dirs.includes(rule.dir),
    );
    return `reference/${found?.package ?? rule.dir}.md`;
  }
  const [role = "any"] = rolesOf(rule);
  return role === "any"
    ? `common/${rule.id.split(".")[0]}.md`
    : `roles/${role}.md`;
}

// A link of the guide to a rule goes to the page that prints it.
export function guideProblems(corpus: Corpus, root: string): string[] {
  const at = join(root, GUIDE);
  const text = existsSync(at) ? readFileSync(at, "utf8") : "";
  return guideLinks(text).flatMap(({ page, id }) => {
    const rule = corpus.index.rules.get(id);
    const there = rule ? `spec/${pageOf(corpus, rule)}` : page;
    return there === page
      ? []
      : [`${GUIDE}: the link to ${id} goes to ${page}, not ${there}`];
  });
}

// How a link from `from` reaches the anchor of `id`.
export function linkerFor(corpus: Corpus, from: string) {
  return (id: string): string | undefined => {
    const rule = corpus.index.rules.get(id);
    if (!rule) return undefined;
    const page = pageOf(corpus, rule);
    if (page === from) return `#${rule.id}`;
    return `${relative(dirname(`/${from}`), `/${page}`)}#${rule.id}`;
  };
}

interface Plan {
  title: string;
  purpose?: string;
  // The groups of a page's rules: by area, or on an area's own page by
  // the first two parts of the id.
  group: (rule: Rule) => string;
}

const area = (rule: Rule): string => rule.id.split(".")[0] ?? "";

function planOf(corpus: Corpus, page: string): Plan {
  const [kind = "", file = ""] = page.split("/");
  const name = file.replace(/\.md$/u, "");
  if (kind === "roles") {
    const entry = corpus.roles.roles.find((one) => one.role === name);
    return {
      title: `Role: ${name}`,
      ...(entry ? { purpose: entry.title } : {}),
      group: area,
    };
  }
  if (kind === "common") {
    const title = corpus.titles.get(name);
    return {
      title: `Every role: ${name}`,
      ...(title ? { purpose: title } : {}),
      group: (rule) => rule.id.split(".").slice(0, 2).join("."),
    };
  }
  const entry = corpus.roles.packages.find((one) => one.package === name);
  return {
    title: `Reference: ${name}`,
    purpose: `${entry?.title ?? name} These are facts of this TypeScript implementation; no other implementation is bound by them.`,
    group: area,
  };
}

const slug = (text: string): string =>
  text
    .toLowerCase()
    .replaceAll(/[^\w\s-]/gu, "")
    .replaceAll(/\s/gu, "-");

// One page being written: what it holds, and what it has printed so far.
interface Writing {
  corpus: Corpus;
  link: Linker;
  placed: Set<string>;
  // A rule in full the first time this page prints it, else a link.
  place: (id: string) => string[];
}

function writingOf(corpus: Corpus, page: string, rules: Rule[]): Writing {
  const link = linkerFor(corpus, page);
  const depth = page.split("/").length;
  const here = new Set(rules.map((rule) => rule.id));
  const placed = new Set<string>();
  const place = (id: string): string[] => {
    const rule = corpus.index.rules.get(id);
    if (!rule) return [`\`${id}\``];
    if (!here.has(rule.id) || placed.has(rule.id))
      return [ruleLink(corpus, rule, link)];
    placed.add(rule.id);
    return ruleBlock(corpus, rule, link, depth);
  };
  return { corpus, link, placed, place };
}

function proceduresOf(writing: Writing, procedures: Rule[]): string[] {
  if (procedures.length === 0) return [];
  const { corpus, link, placed, place } = writing;
  const rows = procedures.map((rule) => [
    `[${rule.id}](#${rule.id})`,
    rule.says ?? "",
  ]);
  const body = [
    "## Procedures",
    "",
    ...table(["procedure", "what it does"], rows),
    "",
  ];
  for (const rule of procedures) {
    placed.add(rule.id);
    body.push(
      `### ${rule.id}`,
      "",
      `<a id="${rule.id}"></a>`,
      ruleLine(corpus, rule, link),
      "",
      ...stepList(corpus, rule, link, place),
    );
  }
  return body;
}

function renderPage(corpus: Corpus, page: string, rules: Rule[]): string {
  const plan = planOf(corpus, page);
  const writing = writingOf(corpus, page, rules);
  const procedures = rules.filter((rule) => rule.steps);
  const body = proceduresOf(writing, procedures);
  const groups = new Map<string, string[]>();
  for (const rule of rules) {
    if (writing.placed.has(rule.id)) continue;
    const key = plan.group(rule);
    groups.set(key, [
      ...(groups.get(key) ?? []),
      ...writing.place(rule.id),
      "",
    ]);
  }
  // What every adapter keeps binds each port's adapters too.
  if (PORT_ROLES.some((one) => page === `roles/${one}.md`)) {
    const common = adapterRules(corpus).flatMap((rule) => [
      ruleLink(corpus, rule, writing.link),
      "",
    ]);
    if (common.length > 0) groups.set("every adapter", common);
  }
  for (const [name, lines] of groups) body.push(`## ${name}`, "", ...lines);
  const contents = [
    ...(procedures.length > 0 ? ["- [Procedures](#procedures)"] : []),
    ...procedures.map((rule) => `  - [${rule.id}](#${rule.id})`),
    ...[...groups.keys()].map((name) => `- [${name}](#${slug(name)})`),
  ];
  return [
    `# ${plan.title}`,
    "",
    `${BANNER} Protocol ${corpus.manifest.protocol}.`,
    "",
    ...(plan.purpose ? [plan.purpose, ""] : []),
    "## Contents",
    "",
    ...contents,
    "",
    ...body,
  ].join("\n");
}

const adapterRules = (corpus: Corpus): Rule[] =>
  corpus.rules.filter(
    (rule) => rule.binds === "protocol" && rolesOf(rule).includes("adapter"),
  );

// Every page, by its path under `PAGES`, unformatted.
export function renderPages(corpus: Corpus): Map<string, string> {
  const byPage = new Map<string, Rule[]>();
  for (const rule of corpus.rules) {
    const page = pageOf(corpus, rule);
    byPage.set(page, [...(byPage.get(page) ?? []), rule]);
  }
  const pages = new Map<string, string>();
  for (const [page, rules] of [...byPage].toSorted(([a], [b]) =>
    a.localeCompare(b),
  ))
    pages.set(page, `${renderPage(corpus, page, rules)}\n`);
  return pages;
}
