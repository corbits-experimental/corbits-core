// .ai/docs/spec/CONFORMANCE.md: how to run the corpus without bun, and the
// one number that matters, the portable share: for each role, the
// fraction of its protocol `must` rules that a language-neutral check
// shows (a data row, a scenario, or the exported type that states it)
// rather than TypeScript alone. Nothing here is a baseline: the numbers
// are reported, never compared.

import { table } from "./spec-blocks.ts";
import { CONFORMANCE, gradeOf, type Corpus } from "./spec-corpus.ts";
import { BANNER, linkerFor } from "./spec-pages.ts";
import { rolesOf, type Rule } from "./spec-records.ts";

export const CONFORMANCE_PAGE = "CONFORMANCE.md";

// Per role: [portable, protocol must rules, ts, unchecked].
export function sharesOf(corpus: Corpus): Map<string, number[]> {
  const roles = new Map<string, number[]>();
  for (const rule of corpus.rules) {
    if (rule.binds !== "protocol" || rule.level !== "must") continue;
    const grade = gradeOf(corpus, rule);
    for (const role of rolesOf(rule)) {
      const [held = 0, of = 0, ts = 0, none = 0] = roles.get(role) ?? [];
      roles.set(role, [
        held + (grade === "rows" || grade === "types" ? 1 : 0),
        of + 1,
        ts + (grade === "ts" ? 1 : 0),
        none + (grade === "unchecked" ? 1 : 0),
      ]);
    }
  }
  return new Map([...roles].toSorted(([a], [b]) => a.localeCompare(b)));
}

export const percent = (part: number, whole: number): string =>
  whole === 0 ? "-" : `${((part / whole) * 100).toFixed(1)}%`;

export function shareLine(corpus: Corpus): string {
  const [held, of] = [...sharesOf(corpus).values()].reduce(
    ([a = 0, b = 0], [c = 0, d = 0]) => [a + c, b + d],
    [0, 0],
  );
  return `portable share ${percent(held ?? 0, of ?? 0)} (${held} of ${of} protocol must rules)`;
}

const FAMILIES: Record<string, string> = {
  pure: "rows of a pure function, `subject`: any language runs them",
  stepped: "conversations: each step a call and what it answers",
  node: "whole-data rows a running node answers (`requires`)",
  harness: "rows that still name a world only a TypeScript test builds",
  scenario: "an executor's run against a scripted world",
  golden: "a log read whole, with the views it folds to",
  states: "a log read whole, with the run state it folds to",
  table: "a table read whole",
  fixture: "a fixture read whole",
};

function corpusSection(corpus: Corpus): string[] {
  const counts = new Map<string, number>();
  for (const file of corpus.manifest.files)
    counts.set(file.family, (counts.get(file.family) ?? 0) + 1);
  const rows = [...counts].map(([family, n]) => [
    `\`${family}\``,
    String(n),
    FAMILIES[family] ?? "",
  ]);
  return [
    "## The corpus",
    "",
    `Everything starts at \`${CONFORMANCE}/manifest.json\`. It names every data file, its family, the JSON Schemas each row (or the whole file) satisfies, and for a row file the \`subject\` it runs and its \`matching\`. A row is \`{ id, name, rules, requires?, given, answer }\`; a stepped row has \`steps\` in place of \`answer\`. \`rules\` cites rule ids, a case as \`id#key\`.`,
    "",
    ...table(["family", "files", "what it holds"], rows),
    "",
  ];
}

const RUNNING = [
  "## Running the rows without bun",
  "",
  "1. Read the manifest. Refuse a format or an `operators` version you do not know.",
  "2. Validate every row of a file against each schema the manifest lists for it (`schemas/*.schema.json`, JSON Schema 2020-12); a row that fails is a broken corpus, never a pass.",
  "3. For each row of a `pure` file, ask your implementation of the file's `subject` for its answer to `given`, and match it against `answer` by the matching rule below.",
  "4. Write the report, one JSON line each: a header, one line per row (`row`, `rules`, `result` of `pass`, `fail` or `skipped`), then a summary (`schemas/report.schema.json`). A rule passes when a row citing it passed and none failed; a skipped row proves nothing.",
  "",
  "## The matching rule",
  "",
  "- A refusal matches by its code only, never by its message.",
  "- An object matches key by key; under `exact` the answer holds no key the row does not, under `subset` it may.",
  "- A plain list matches item by item; `$set` and `$subsequence` declare the other two orders.",
  '- A one-key object whose key starts with `$` is an operator; `{ "$": name }` binds a symbolic value where first met and must equal it after.',
  "- Time is never read: a row that needs a clock gives it in `given`.",
  "",
  "## A testee over stdio",
  "",
  "A runner may ask another process instead of linking an implementation: one JSON request a line on its stdin, one answer a line on its stdout, each carrying the request's `id`. `hello` answers `{ format, implementation, subjects }`; `call` with `subject` and `given` answers `{ answer }`, `{ refused: { code } }` or `{ unsupported }`. `bun packages/protocol/scripts/rows-testee.ts` is the reference's testee.",
  "",
  "## The runners",
  "",
  '- `bun run conformance:rows [--testee "<command>"]`: the reference runner, in process or against a testee.',
  "- `bun run conformance:go`: a runner in Go with only its standard library (`conformance-go/`), run against the reference's testee and on its own Go subjects; it shows the corpus needs no TypeScript.",
  "",
];

function shareSection(corpus: Corpus): string[] {
  const rows = [...sharesOf(corpus)].map(
    ([role, [held = 0, of = 0, ts = 0, none = 0]]) => [
      role === "any" ? "every role" : role,
      String(of),
      String(held),
      String(ts),
      String(none),
      percent(held, of),
    ],
  );
  return [
    "## Portable share",
    "",
    "For each role, of its protocol `must` rules: how many a language-neutral check shows (a data row, a scenario, or the exported type that states it), how many TypeScript alone, and how many nothing.",
    "",
    `Overall: ${shareLine(corpus)}.`,
    "",
    ...table(
      [
        "role",
        "must rules",
        "rows or types",
        "ts",
        "unchecked",
        "portable share",
      ],
      rows,
    ),
    "",
  ];
}

function uncheckedSection(corpus: Corpus): string[] {
  const link = linkerFor(corpus, CONFORMANCE_PAGE);
  const owed = corpus.rules.filter(
    (rule: Rule) =>
      rule.binds === "protocol" &&
      rule.level === "must" &&
      gradeOf(corpus, rule) === "unchecked",
  );
  return [
    "## Unchecked rules",
    "",
    "Protocol `must` rules nothing checks. `bun run spec show <id>` says why.",
    "",
    ...owed.map((rule) => `- [${rule.id}](${link(rule.id) ?? ""})`),
    "",
  ];
}

export function conformancePage(corpus: Corpus): string {
  return `${[
    "# Conformance",
    "",
    `${BANNER} Protocol ${corpus.manifest.protocol}.`,
    "",
    "## Contents",
    "",
    "- [The corpus](#the-corpus)",
    "- [Running the rows without bun](#running-the-rows-without-bun)",
    "- [The matching rule](#the-matching-rule)",
    "- [A testee over stdio](#a-testee-over-stdio)",
    "- [The runners](#the-runners)",
    "- [Portable share](#portable-share)",
    "- [Unchecked rules](#unchecked-rules)",
    "",
    ...corpusSection(corpus),
    ...RUNNING,
    ...shareSection(corpus),
    ...uncheckedSection(corpus),
  ].join("\n")}\n`;
}
