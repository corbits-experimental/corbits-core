// What the gate asks of the prose and the procedures themselves: the word
// caps, no section numbers or document names in a statement, no RFC 2119
// keyword where nothing binds, keys unique within a record, every id a
// step, an exit or `throughout` names live, a rule placed by one step at
// most, and every stated refusal code shown by a row or marked unchecked.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { codeOf, isData, resolve, type Index } from "./spec-gate.ts";
import type { Rule } from "./spec-records.ts";
import { GUIDE, type Check } from "./spec-scan.ts";

export const CAPS = { says: 40, why: 40, does: 20, guide: 3000, agents: 800 };
export const INSTRUCTIONS = ["CLAUDE.md", ".ai/docs/AGENTS.md"];

// A code span counts as one word: a type is not prose.
export const wordsOf = (text: string): number =>
  text
    .replaceAll(/`[^`\n]*`/gu, "code")
    .split(/\s+/u)
    .filter(Boolean).length;
const POINTER = /§|\.md\b/u;
// Words that read as binding; neither the guide nor a `why` binds.
const BINDING =
  /\b(?:must|shall|should|required|recommended)\b|\b(?:MAY|OPTIONAL)\b/iu;
const binding = (text: string): boolean =>
  BINDING.test(text.replaceAll(/\b(?:may|optional)\b/gu, ""));

function proseProblems(rule: Rule): string[] {
  const at = `${rule.file}: r[${rule.id}]`;
  const prose: [string, string | undefined, number][] = [
    ["says", rule.says, CAPS.says],
    ["why", rule.why, CAPS.why],
    ...(rule.cases ?? []).map((one): [string, string | undefined, number] => [
      `why of ${one.key}`,
      one.why,
      CAPS.why,
    ]),
    ...(rule.steps ?? []).map((step): [string, string | undefined, number] => [
      `does of ${step.key}`,
      step.does,
      CAPS.does,
    ]),
  ];
  return prose.flatMap(([field, text, cap]) => {
    if (text === undefined) return [];
    const found: string[] = [];
    const n = wordsOf(text);
    if (n > cap) found.push(`${at}: ${field} has ${n} words, over ${cap}`);
    if (POINTER.test(text))
      found.push(`${at}: ${field} names a section or a document; name a rule`);
    if (!field.startsWith("says") && binding(text))
      found.push(`${at}: ${field} uses an RFC 2119 keyword`);
    return found;
  });
}

function keyProblems(rule: Rule, index: Index, placed: Map<string, string>) {
  const at = `${rule.file}: r[${rule.id}]`;
  const found: string[] = [];
  const steps = rule.steps ?? [];
  const exits = steps.flatMap((step) => step.exits ?? []);
  const keys = [
    ...(rule.cases ?? []).map((one) => one.key),
    ...steps.map((step) => step.key),
    ...exits.flatMap((exit) => ("key" in exit ? [exit.key] : [])),
  ];
  for (const key of new Set(keys.filter((k, i) => keys.indexOf(k) !== i)))
    found.push(`${at}: the key ${key} is used twice`);
  const live = (id: string, what: string): Rule | undefined => {
    const named = index.rules.get(id);
    if (!named) found.push(`${at}: ${what} names no rule ${id}`);
    return named;
  };
  for (const step of steps) {
    for (const id of step.rules ?? []) {
      const one = live(id, `step ${step.key}`)?.id ?? id;
      const other = placed.get(one);
      if (other) found.push(`${at}: ${one} is placed by ${other} too`);
      placed.set(one, `${rule.id}#${step.key}`);
    }
    for (const exit of step.exits ?? []) {
      if (!("use" in exit)) continue;
      const used = live(exit.use, `step ${step.key}`);
      if (used && !used.ordered)
        found.push(`${at}: step ${step.key} uses ${exit.use}, not ordered`);
      for (const key of exit.except ?? [])
        if (used && !used.cases?.some((one) => one.key === key))
          found.push(`${at}: step ${step.key} excepts no case ${key}`);
    }
  }
  for (const id of rule.throughout ?? []) live(id, "throughout");
  if ((rule.ordered || rule.columns) && !rule.cases)
    found.push(`${at}: ordered or columns without cases`);
  return found;
}

// Each `id#key` a data row cites, as the rule's own id.
function citedParts(index: Index, checks: readonly Check[]): Set<string> {
  const parts = new Set<string>();
  for (const check of checks.filter((one) => isData(one))) {
    for (const cite of [...check.cites, ...check.older]) {
      const found = resolve(index, cite);
      if ("rule" in found && found.key !== undefined)
        parts.add(`${found.rule.id}#${found.key}`);
    }
  }
  return parts;
}

function codeProblems(rule: Rule, parts: Set<string>): string[] {
  const exits = (rule.steps ?? []).flatMap((step) => step.exits ?? []);
  const coded = [...(rule.cases ?? []), ...exits].flatMap((one) =>
    "key" in one && one.code !== undefined ? [one] : [],
  );
  return coded.flatMap((one) =>
    parts.has(`${rule.id}#${one.key}`) ||
    rule.unchecked ||
    ("unchecked" in one && one.unchecked)
      ? []
      : [
          `${rule.file}: r[${rule.id}]#${one.key} refuses ${codeOf(one)} and no row shows it (cite it, or say why it is unchecked)`,
        ],
  );
}

function fileProblems(root: string): string[] {
  const read = (path: string): string =>
    existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : "";
  const found: string[] = [];
  const guide = read(GUIDE);
  if (wordsOf(guide) > CAPS.guide)
    found.push(`${GUIDE}: ${wordsOf(guide)} words, over ${CAPS.guide}`);
  const prose = guide.replaceAll(/```[\s\S]*?```|`[^`\n]*`/gu, "");
  if (binding(prose)) found.push(`${GUIDE}: uses an RFC 2119 keyword`);
  const told = INSTRUCTIONS.map((path) => wordsOf(read(path)));
  const sum = told.reduce((a, b) => a + b, 0);
  if (sum > CAPS.agents)
    found.push(
      `${INSTRUCTIONS.join(" + ")}: ${sum} words, over ${CAPS.agents}`,
    );
  return found;
}

export function shapeProblems(
  root: string,
  rules: readonly Rule[],
  index: Index,
  checks: readonly Check[],
): string[] {
  const placed = new Map<string, string>();
  const parts = citedParts(index, checks);
  return [
    ...rules.flatMap((rule) => [
      ...proseProblems(rule),
      ...keyProblems(rule, index, placed),
      ...codeProblems(rule, parts),
    ]),
    ...fileProblems(root),
  ];
}
