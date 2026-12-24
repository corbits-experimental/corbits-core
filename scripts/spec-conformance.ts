// .ai/docs/spec/CONFORMANCE.md: how to run the corpus without bun, and the
// number that matters, the portable share: for each role, the fraction of
// its observable protocol `must` rules that a data row or a scenario shows.
// A rule only an exported type states, or only TypeScript checks, is not
// portable: another language can run neither.

import { CONVERSATIONS_PAGE, conversationsPage } from "./spec-conversations.ts";
import { SUBJECTS_PAGE, subjectsPage } from "./spec-subjects.ts";
import { table } from "./spec-blocks.ts";
import {
  CONFORMANCE,
  gradeOf,
  observable,
  rowsOf,
  type Corpus,
  type Grade,
} from "./spec-corpus.ts";
import { BANNER, linkerFor } from "./spec-pages.ts";
import { rolesOf, type Rule } from "./spec-records.ts";

export { owedProblems, pruneOwed } from "./spec-owed.ts";

const CONFORMANCE_PAGE = "CONFORMANCE.md";

export type Share = Record<Grade, number>;

const none = (): Share => ({
  rows: 0,
  types: 0,
  ts: 0,
  unchecked: 0,
  unobservable: 0,
});

// Per role, its protocol `must` rules by what checks them.
export function sharesOf(corpus: Corpus): Map<string, Share> {
  const roles = new Map<string, Share>();
  for (const rule of corpus.rules) {
    if (rule.binds !== "protocol" || rule.level !== "must") continue;
    for (const role of rolesOf(rule)) {
      const share = roles.get(role) ?? none();
      share[gradeOf(corpus, rule)] += 1;
      roles.set(role, share);
    }
  }
  return new Map([...roles].toSorted(([a], [b]) => a.localeCompare(b)));
}

// The rules of a share a check could show.
const seen = ({ rows, types, ts, unchecked }: Share): number =>
  rows + types + ts + unchecked;

export const percent = (part: number, whole: number): string =>
  whole === 0 ? "-" : `${((part / whole) * 100).toFixed(1)}%`;

export function shareLine(corpus: Corpus): string {
  const rules = corpus.rules.filter((rule) => observable(rule));
  const held = rules.filter((rule) => gradeOf(corpus, rule) === "rows").length;
  return `portable share ${percent(held, rules.length)} (rows show ${held} of ${rules.length} observable protocol must rules)`;
}

// The cases of those rules, and how many a row cites by their key.
export function caseLine(corpus: Corpus): string {
  let held = 0;
  let of = 0;
  for (const rule of corpus.rules) {
    if (!observable(rule)) continue;
    for (const one of rule.cases ?? []) {
      of += 1;
      if (rowsOf(corpus, `${rule.id}#${one.key}`).length > 0) held += 1;
    }
  }
  return `rows cite ${held} of the ${of} cases of those rules by key (${percent(held, of)})`;
}

const FAMILIES: Record<string, string> = {
  pure: "rows of a pure function, `subject`: any language runs them",
  stepped: "conversations: each step a call and what it answers",
  node: "whole-data rows a running node answers (`requires`)",
  adapter:
    "rows of an adapter's `subject`: a testee that holds the adapter runs them",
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
  "A runner may ask another process instead of linking an implementation: one JSON request a line on its stdin, one answer a line on its stdout, each carrying the request's `id`. `hello` answers `{ format, implementation, subjects }`; `call` with `subject` and `given` answers `{ answer }`, `{ refused: { code } }` or `{ unsupported }`. `bun packages/protocol/scripts/rows-testee.ts` is the reference's testee. [SUBJECTS.md](SUBJECTS.md) says what each subject is given and answers, and [CONVERSATIONS.md](CONVERSATIONS.md) how a testee of a port, a node or a hub is driven.",
  "",
  "## The runners",
  "",
  '- `bun run conformance:rows [--testee "<command>"]`: the reference runner, in process or against a testee.',
  "- `bun run conformance:go`: a runner in Go with only its standard library (`conformance-go/`), run against the reference's testee and on its own Go subjects; it shows the corpus needs no TypeScript.",
  "- `bun run conformance:spikes [go] [rust] [cpp]`: the reference runner against Core in Rust (`rust/corbits-core`) and the Go and C++ implementations in `spikes/`; `spikes/unsupported.json` lists what is out of their scope, and `unsupported.json` in a spike's own folder what is out of its scope alone.",
  "",
];

function shareSection(corpus: Corpus): string[] {
  const rows = [...sharesOf(corpus)].map(([role, share]) => [
    role === "any" ? "every role" : role,
    String(seen(share)),
    String(share.rows),
    String(share.types),
    String(share.ts),
    String(share.unchecked),
    String(share.unobservable),
    percent(share.rows, seen(share)),
  ]);
  return [
    "## Portable share",
    "",
    "For each role, of its protocol `must` rules: how many a check could show, and of those how many a data row or a scenario shows, how many only an exported type states, how many TypeScript alone checks, and how many nothing does. A rule no finite check can show, in any language, is `unobservable`: it says why, and counts in no share.",
    "",
    `Overall: ${shareLine(corpus)}; ${caseLine(corpus)}.`,
    "",
    "The rules still owed a row are listed in `spec/owed.txt`, which only shrinks.",
    "",
    ...table(
      [
        "role",
        "observable",
        "rows",
        "types",
        "ts",
        "unchecked",
        "unobservable",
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

function conformancePage(corpus: Corpus): string {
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

export { subjectProblems } from "./spec-subjects.ts";

// The pages an implementation is checked from, by name.
export const corpusPages = (corpus: Corpus): [string, string][] => [
  [CONFORMANCE_PAGE, conformancePage(corpus)],
  [SUBJECTS_PAGE, subjectsPage(corpus)],
  [CONVERSATIONS_PAGE, conversationsPage(corpus)],
];
