// How the CLI prints: plain text, or `--json` one object a line; at most
// 120 lines, cut only between blocks (a statement, table or step list is
// never cut) with a count of what was left and how to narrow; the last
// line is the corpus hash, its size and how many citations are stale.

import { gradeOf, type Corpus } from "./spec-corpus.ts";
import { LEVEL } from "./spec-blocks.ts";
import { rolesOf, type Rule } from "./spec-records.ts";

export const MAX_LINES = 120;

// Text as the CLI shows it: `r[id]` as the bare id.
export const plain = (text: string): string =>
  text.replaceAll(/(?<![\w`])r\[([^\]]+)\]/gu, "$1");

export function footer(corpus: Corpus): string {
  return `spec ${corpus.hash} · ${corpus.rules.length} rules · ${corpus.stale.length} stale`;
}

// `<id> · <role> · MUST|MAY · <binds> · <grade> — <says>`
export function lineOf(corpus: Corpus, rule: Rule): string {
  const says = rule.says ? ` — ${plain(rule.says)}` : "";
  return `${rule.id} · ${rolesOf(rule).join(",")} · ${LEVEL[rule.level]} · ${rule.binds} · ${gradeOf(corpus, rule)}${says}`;
}

export function objectOf(corpus: Corpus, rule: Rule): object {
  const { dir: _dir, file, ...record } = rule;
  return { ...record, grade: gradeOf(corpus, rule), file };
}

export interface Printed {
  blocks: string[][];
  objects?: object[];
  // How to narrow, when the blocks are cut.
  narrow: string;
}

export function print(
  corpus: Corpus,
  printed: Printed,
  flags: { json: boolean; all: boolean },
): void {
  if (flags.json) {
    for (const one of printed.objects ?? []) console.log(JSON.stringify(one));
    console.log(JSON.stringify({ footer: footer(corpus) }));
    return;
  }
  const out: string[] = [];
  let shown = 0;
  for (const block of printed.blocks) {
    const room = MAX_LINES - 2 - out.length;
    if (!flags.all && shown > 0 && block.length > room) break;
    out.push(...block);
    shown++;
  }
  console.log(out.join("\n"));
  const left = printed.blocks.length - shown;
  if (left > 0)
    console.log(
      `… ${left} more of ${printed.blocks.length} not shown; ${printed.narrow}, or add --all`,
    );
  console.log(footer(corpus));
}
