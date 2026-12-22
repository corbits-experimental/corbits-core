// spec/owed.txt: the ids of the protocol `must` rules no data row shows yet,
// one a line. It is the list of what the corpus still owes an implementation
// in another language, and it only shrinks: a rule that is not on it needs a
// row before it lands, or `unobservable` with the reason no row can show it.
// `spec build` drops the ids that are paid; nothing adds one.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { owedOf, type Corpus } from "./spec-corpus.ts";

const OWED = "spec/owed.txt";

function listed(root: string): string[] | undefined {
  const path = join(root, OWED);
  if (!existsSync(path)) return undefined;
  return readFileSync(path, "utf8").split("\n").filter(Boolean);
}

export function owedProblems(corpus: Corpus): string[] {
  const list = listed(corpus.root);
  if (list === undefined) return [];
  const owed = new Set(owedOf(corpus));
  const held = new Set(list);
  const files = new Map(corpus.rules.map((rule) => [rule.id, rule.file]));
  return [
    ...[...owed]
      .filter((id) => !held.has(id))
      .map(
        (id) =>
          `${files.get(id) ?? OWED}: r[${id}] has no data row: write one, or say why none can show it (\`unobservable\`)`,
      ),
    ...list
      .filter((id) => !owed.has(id))
      .map(
        (id) => `${OWED}: r[${id}] is owed no row; run \`bun run spec build\``,
      ),
  ];
}

export function pruneOwed(corpus: Corpus): void {
  const list = listed(corpus.root);
  if (list === undefined) return;
  const owed = new Set(owedOf(corpus));
  const left = list.filter((id) => owed.has(id)).map((id) => `${id}\n`);
  writeFileSync(join(corpus.root, OWED), left.join(""));
}
