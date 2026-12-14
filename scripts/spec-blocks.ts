// A rule as a page prints it: its line `<id> · MUST|MAY · <grade> —
// <says>`, then, only when present and in this order, its cases table, the
// type that states it, one example row and `Why:`. A procedure prints its
// steps as a numbered list, each with the rules it places and a table of
// its early returns. Nothing else: no test titles, no paths of checks.

import { exampleOf, gradeOf, type Corpus } from "./spec-corpus.ts";
import { codeOf } from "./spec-gate.ts";
import { typesOf, type Case, type Rule, type Step } from "./spec-records.ts";

// Where a rule prints in full, as a link from the page being written.
export type Linker = (id: string) => string | undefined;

export const LEVEL = { must: "MUST", may: "MAY" } as const;

const cell = (text: string): string =>
  text.replaceAll("|", String.raw`\|`).replaceAll("\n", " ");
export const table = (head: string[], rows: string[][]): string[] => [
  `| ${head.map((one) => cell(one)).join(" | ")} |`,
  `| ${head.map(() => "---").join(" | ")} |`,
  ...rows.map((cells) => `| ${cells.map((one) => cell(one)).join(" | ")} |`),
];

// `r[id]` and `r[id#key]` as links to where the rule prints; an id that
// names no rule stays as it was written, in code.
export function linked(text: string, link: Linker): string {
  return text.replaceAll(/(?<![\w`])r\[([^\]]+)\]/gu, (whole, cite: string) => {
    const target = link(cite.split("#")[0] ?? "");
    return target ? `[${cite}](${target})` : `\`${whole}\``;
  });
}

export function ruleLine(corpus: Corpus, rule: Rule, link: Linker): string {
  const says = rule.says ? ` — ${linked(rule.says, link)}` : "";
  return `**${rule.id}** · ${LEVEL[rule.level]} · ${gradeOf(corpus, rule)}${says}`;
}

// A rule printed elsewhere: its line, its id the link there.
export function ruleLink(corpus: Corpus, rule: Rule, link: Linker): string {
  const says = rule.says ? ` — ${linked(rule.says, link)}` : "";
  const to = link(rule.id) ?? `#${rule.id}`;
  return `[${rule.id}](${to}) · ${LEVEL[rule.level]} · ${gradeOf(corpus, rule)}${says}`;
}

function headsOf(rule: Rule): string[] {
  const columns = rule.columns ?? [];
  if (columns.length >= 3) return columns.slice(0, 3);
  if (columns.length === 2) return ["key", ...columns];
  return ["key", "when", "answer"];
}

export function casesTable(corpus: Corpus, rule: Rule, link: Linker): string[] {
  const cases = rule.cases ?? [];
  const examples = cases.map(
    (one) => exampleOf(corpus, `${rule.id}#${one.key}`, Infinity)?.at ?? "",
  );
  const extra: [string, (one: Case, i: number) => string][] = [
    ["code", (one) => (one.code ? `\`${one.code}\`` : "")],
    ["message", (one) => one.message ?? ""],
    ["example", (_one, i) => (examples[i] ? `\`${examples[i]}\`` : "")],
  ];
  const shown = extra.filter(([, of]) => cases.some((one, i) => of(one, i)));
  const head = [
    ...(rule.ordered ? ["#"] : []),
    ...headsOf(rule),
    ...shown.map(([name]) => name),
  ];
  const rows = cases.map((one, i) =>
    (rule.ordered ? [String(i + 1)] : []).concat(
      `\`${one.key}\``,
      linked(one.when, link),
      linked(one.answer ?? "", link),
      shown.map(([, of]) => of(one, i)),
    ),
  );
  return table(head, rows);
}

const EXPORTS = "EXPORTS.md";

// The blocks beneath a rule's line. `depth` is how far the page is below
// `.ai/docs`, for the link to the exports.
export function ruleBody(
  corpus: Corpus,
  rule: Rule,
  link: Linker,
  depth: number,
): string[][] {
  const blocks: string[][] = [];
  if (rule.cases) blocks.push(casesTable(corpus, rule, link));
  if (rule.table)
    blocks.push(
      table(
        rule.table.head,
        rule.table.rows.map((cells) => cells.map((one) => linked(one, link))),
      ),
    );
  if (rule.code)
    blocks.push([
      `\`\`\`${rule.code.lang ?? ""}`,
      ...rule.code.text.split("\n"),
      "```",
    ]);
  const types = typesOf(rule);
  if (types.length > 0) {
    const to = `${"../".repeat(depth)}${EXPORTS}`;
    blocks.push([
      `Type: ${types.map((name) => `[\`${name}\`](${to})`).join(", ")}`,
    ]);
  }
  const example = exampleOf(corpus, rule.id);
  if (example)
    blocks.push([
      `Example \`${example.at}\`:`,
      "",
      "```json",
      example.text,
      "```",
    ]);
  const whys = [
    ...(rule.why ? [`Why: ${linked(rule.why, link)}`] : []),
    ...(rule.cases ?? []).flatMap((one) =>
      one.why ? [`Why (\`${one.key}\`): ${linked(one.why, link)}`] : [],
    ),
  ];
  if (whys.length > 0) blocks.push(whys);
  return blocks;
}

const indent = (lines: string[], by: string): string[] =>
  lines.map((line) => (line ? `${by}${line}` : line));

// A rule in full: its anchor, line and body.
export function ruleBlock(
  corpus: Corpus,
  rule: Rule,
  link: Linker,
  depth: number,
): string[] {
  const lines = [`<a id="${rule.id}"></a>`, ruleLine(corpus, rule, link)];
  for (const block of ruleBody(corpus, rule, link, depth))
    lines.push("", ...block);
  return lines;
}

function exitRows(
  corpus: Corpus,
  step: Step,
  link: Linker,
  shown: string[],
): string[][] {
  return (step.exits ?? []).flatMap((exit) => {
    if ("use" in exit && shown.includes(exit.use)) return [];
    if ("key" in exit)
      return [
        [
          linked(exit.when, link),
          linked(exit.answer, link),
          exit.code ? `\`${exit.code}\`` : "",
        ],
      ];
    const used = corpus.index.rules.get(exit.use);
    const left = (used?.cases ?? []).filter(
      (one) => !(exit.except ?? []).includes(one.key),
    );
    const by = link(exit.use) ?? `#${exit.use}`;
    return left.map((one) => [
      `${linked(one.when, link)} ([${exit.use}#${one.key}](${by}))`,
      linked(one.answer ?? "", link),
      codeOf(one) ? `\`${codeOf(one)}\`` : "",
    ]);
  });
}

// A procedure's steps as a numbered list. `place(id)` prints a rule the
// step places: in full if this page holds it, else as a linked line.
export function stepList(
  corpus: Corpus,
  rule: Rule,
  link: Linker,
  place: (id: string) => string[],
): string[] {
  const lines: string[] = [];
  (rule.steps ?? []).forEach((step, i) => {
    const first = (step.rules ?? [])
      .map((id) => corpus.index.rules.get(id)?.says)
      .find(Boolean);
    const said = step.does ?? first ?? step.key;
    const each = step.each ? `For each ${step.each}: ` : "";
    const repeat = step.repeat ? ` Repeat ${step.repeat}.` : "";
    const marker = `${i + 1}. `;
    lines.push(`${marker}${each}${linked(said, link)}${repeat}`);
    const pad = " ".repeat(marker.length);
    for (const id of step.rules ?? [])
      lines.push("", ...indent(place(id), pad));
    // A precedence the step prints in full is not spliced in again.
    const exits = exitRows(corpus, step, link, step.rules ?? []);
    // A code column only where some exit refuses with a code.
    const coded = exits.some((row) => row[2]);
    const rows = coded ? exits : exits.map((row) => row.slice(0, 2));
    const head = coded ? ["if", "answer", "code"] : ["if", "answer"];
    if (exits.length > 0) lines.push("", ...indent(table(head, rows), pad));
    lines.push("");
  });
  const throughout = rule.throughout ?? [];
  if (throughout.length > 0) {
    lines.push("Throughout:", "");
    for (const id of throughout) lines.push(...place(id), "");
  }
  return lines;
}
