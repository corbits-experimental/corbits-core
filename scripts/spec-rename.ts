// `spec rename <old> <new>`: the rule's id changes, its old id is kept in
// `was` so a citation not yet rewritten still resolves, every citation the
// repository holds is rewritten, and its lock entry moves with it. Only
// the lines that change are written.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ID, RULES } from "./spec-records.ts";
import type { Corpus } from "./spec-corpus.ts";
import type { Lock } from "./spec-lock.ts";

const escape = (text: string): string =>
  text.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);

// Where an id stands as a citation: not inside a longer id.
export const citation = (id: string): RegExp =>
  new RegExp(`(?<![\\w.-])${escape(id)}(?![\\w-]|\\.[a-z0-9])`, "gu");

function rewrite(root: string, file: string, change: (line: string) => string) {
  const path = join(root, file);
  const lines = readFileSync(path, "utf8").split("\n");
  let changed = 0;
  const next = lines.map((line) => {
    const made = change(line);
    if (made !== line) changed++;
    return made;
  });
  if (changed > 0) writeFileSync(path, next.join("\n"));
  return changed;
}

export function rename(corpus: Corpus, from: string, to: string): string[] {
  const rule = corpus.index.rules.get(from);
  if (!rule || rule.id !== from) return [`no rule ${from}`];
  if (!ID.test(to) || corpus.index.rules.has(to))
    return [`${to} is malformed or taken`];
  if (to.split(".")[0] !== from.split(".")[0])
    return [`${to} would move to another area's file; keep the first part`];
  const { root } = corpus;
  const said: string[] = [];
  const own = (line: string): string => {
    if (!line.startsWith(`{"id":${JSON.stringify(from)}`)) return line;
    const held = JSON.parse(line) as Record<string, unknown>;
    const was = [...((held.was as string[] | undefined) ?? []), from];
    return JSON.stringify({ ...held, id: to, was });
  };
  rewrite(root, rule.file, own);
  const pattern = citation(from);
  const files = new Set([
    ...corpus.rules.map((one) => one.file).filter((f) => f.startsWith(RULES)),
    ...corpus.checks.map((check) => check.file),
  ]);
  for (const file of files) {
    const n = rewrite(root, file, (line) =>
      line.startsWith(`{"id":${JSON.stringify(to)}`)
        ? line
        : line.replaceAll(pattern, to),
    );
    if (n > 0) said.push(`${file}: ${n} line(s)`);
  }
  const lockPath = join(root, "spec", "lock.json");
  const lock = JSON.parse(readFileSync(lockPath, "utf8")) as Lock;
  if (lock[from]) {
    lock[to] = lock[from];
    delete lock[from];
    writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
  }
  return [`renamed ${from} to ${to}`, ...said];
}
