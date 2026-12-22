// .ai/docs/spec/SUBJECTS.md: what a testee is asked under each subject the
// manifest names, from the schemas its rows satisfy: a schema's title says
// what the rows are, its description what `given` holds and what `answer`
// means. A subject whose schemas say neither is a problem of the corpus,
// since another language could learn it only from the reference's source.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CONFORMANCE, type Corpus } from "./spec-corpus.ts";

export const SUBJECTS_PAGE = "SUBJECTS.md";

// The envelope every row satisfies, which says nothing of one subject.
const ENVELOPE = "schemas/row.schema.json";

interface Said {
  readonly title?: string;
  readonly description?: string;
}

interface Asked {
  readonly files: string[];
  readonly schemas: Set<string>;
  readonly requires: Set<string>;
}

function askedOf(corpus: Corpus): [string, Asked][] {
  const subjects = new Map<string, Asked>();
  for (const { subject, path, schemas, requires = [] } of corpus.manifest
    .files) {
    if (subject === undefined) continue;
    const asked = subjects.get(subject) ?? {
      files: [],
      schemas: new Set<string>(),
      requires: new Set<string>(),
    };
    asked.files.push(path);
    for (const schema of schemas)
      if (schema !== ENVELOPE) asked.schemas.add(schema);
    for (const one of requires) asked.requires.add(one);
    subjects.set(subject, asked);
  }
  return [...subjects].toSorted(([a], [b]) => a.localeCompare(b));
}

function saidBy(corpus: Corpus, schema: string): Said {
  const at = join(corpus.root, CONFORMANCE, schema);
  return existsSync(at) ? (JSON.parse(readFileSync(at, "utf8")) as Said) : {};
}

export function subjectProblems(corpus: Corpus): string[] {
  return askedOf(corpus).flatMap(([subject, { schemas, files }]) =>
    [...schemas].some((schema) => {
      const { title, description } = saidBy(corpus, schema);
      return title !== undefined && description !== undefined;
    })
      ? []
      : [
          `${CONFORMANCE}/${files[0] ?? ""}: no schema of subject ${subject} has a title and a description of what it is given and answers`,
        ],
  );
}

const sentence = (text: string): string =>
  /[.!?]$/u.test(text) ? text : `${text}.`;

function section(
  corpus: Corpus,
  [subject, { files, schemas, requires }]: [string, Asked],
): string[] {
  const needs = [...requires].map((one) => `\`${one}\``).join(", ");
  const said = [...schemas].flatMap((schema) => {
    const { title = "", description } = saidBy(corpus, schema);
    // A title opens with its rows' files, which the line above names.
    const what = title.replace(/^\S+\.jsonl(?: and \S+\.jsonl)*: /u, "");
    const lines = [sentence(what)];
    if (description) lines.push(description);
    return lines.concat("");
  });
  return [
    `<a id="${subject}"></a>`,
    "",
    `### \`${subject}\``,
    "",
    `Rows: ${files.map((file) => `\`${file}\``).join(", ")}. Schema: ${[...schemas].map((schema) => `\`${schema}\``).join(", ")}.${needs ? ` Requires ${needs}.` : ""}`,
    "",
    ...said,
  ];
}

export function subjectsPage(corpus: Corpus): string {
  const asked = askedOf(corpus);
  return `${[
    "# Subjects",
    "",
    `Generated from the corpus's manifest and schemas. Do not edit. Protocol ${corpus.manifest.protocol}.`,
    "",
    `What a testee is asked under each \`subject\` of \`${CONFORMANCE}/manifest.json\`, and what it answers. The files named here are in that folder; a row's schema gives the exact shape of its \`given\` and \`answer\`, and [CONFORMANCE.md](CONFORMANCE.md) how they are run and matched.`,
    "",
    "- A refusal is `{ refused: { code } }`, and only its code is compared.",
    "- A key whose value is absent is left out, never null, unless a subject says null.",
    "- A row that names a module means the one `modules/registry.json` gives that name, and one that names the integrity scheme `fnv1a64` the one [fixture.scheme](roles/runner.md#fixture.scheme) defines.",
    "",
    "Two subjects have no row file of their own:",
    "",
    "- `run.replay` is given `{ events }`, a golden log whole, and answers `[{ seq, legal, state }]`, an entry an event: whether it is a legal transition from the events before it, and the whole state after it. A runner compares each `state` with the line of `states/<log>.jsonl` at that seq, exactly ([fixture.logs](roles/runner.md#fixture.logs)).",
    "- `executor.scenario` is given a scenario's world and answers what its executors did there ([scenario.row](roles/runner.md#scenario.row)).",
    "",
    "## Contents",
    "",
    ...asked.map(([subject]) => `- [${subject}](#${subject})`),
    "",
    "## The subjects",
    "",
    ...asked.flatMap((one) => section(corpus, one)),
  ].join("\n")}\n`;
}
