// The gate: joins the rules to the checks that cite them and judges the
// hard rules. No count is ratcheted and nothing here writes a baseline.
//   1. every cited id names a live rule (unknown or retired fails);
//   2. every `must` rule has a check, a `type`, `unchecked` or `unobservable`,
//      and no row shows an `unobservable` one;
//   3. every data row cites a rule;
//   4. a row citing a refusing case refuses with its code;
//   5. a rule whose statement changed, or a citation not confirmed, fails
//      until `spec confirm` (spec-lock.ts);
//   6. a rule no row shows is listed in spec/owed.txt, which only shrinks
//      (spec-owed.ts);
//   7. (spec.ts) a generated page equals what the generator prints.
// A rule's former ids (`was`) still resolve to it.

import type { Check } from "./spec-scan.ts";
import type { Rule } from "./spec-records.ts";

// Today's rows cite in older forms: a case as `rule.key`, a transition by
// its bare key, a surface as `rule@http`, or a bare label that names no
// rule. Each is counted until the rows are migrated; then this turns true
// and every one of them, and every row citing nothing, fails.
export const ROWS_MIGRATED = true;

export interface Joined {
  checksOf: Map<string, Check[]>;
  // Citations in an older form, by file.
  legacy: Map<string, number>;
  // Data rows citing no rule, by file.
  uncited: Map<string, number>;
  problems: string[];
}

export interface Index {
  rules: Map<string, Rule>;
  retired: ReadonlySet<string>;
}

// Each rule by its id and by every id it was.
export function indexOf(
  rules: readonly Rule[],
  retired: ReadonlySet<string>,
): Index {
  const index: Index = { rules: new Map(), retired };
  for (const rule of rules)
    for (const old of rule.was ?? []) index.rules.set(old, rule);
  for (const rule of rules) index.rules.set(rule.id, rule);
  return index;
}

type Resolved =
  | { rule: Rule; key?: string; legacy: boolean }
  | { label: true }
  | { error: string };

// The part of a rule `#key` names: a case, a step or a step's exit.
export function partOf(
  rule: Rule,
  key: string,
): { answer?: string; code?: string } | undefined {
  const steps = rule.steps ?? [];
  const parts: { key: string; answer?: string; code?: string }[] = [
    ...(rule.cases ?? []),
    ...steps.map((step) => ({ key: step.key })),
    ...steps.flatMap((step) =>
      (step.exits ?? []).flatMap((exit) => ("key" in exit ? [exit] : [])),
    ),
  ];
  return parts.find((one) => one.key === key);
}

const caseOf = (rule: Rule, key: string): boolean =>
  partOf(rule, key) !== undefined;

// What a citation names, in the target form or one it replaces.
export function resolve(index: Index, cite: string): Resolved {
  const { rules, retired } = index;
  const [whole = "", surface] = cite.split("@");
  const [id = "", key] = whole.split("#");
  if (retired.has(id)) return { error: `cites retired rule ${cite}` };
  if (surface) {
    const bound = rules.get(`${id}.http`);
    return bound
      ? { rule: bound, legacy: true }
      : { error: `cites unknown rule ${cite}` };
  }
  const rule = rules.get(id);
  // A former id resolves, and is counted as an older form.
  const legacy = rule !== undefined && rule.id !== id;
  if (rule && key === undefined) return { rule, legacy };
  if (rule && key !== undefined && caseOf(rule, key))
    return { rule, key, legacy };
  const dot = id.lastIndexOf(".");
  const parent = rules.get(id.slice(0, dot));
  if (key === undefined && parent && caseOf(parent, id.slice(dot + 1))) {
    return { rule: parent, key: id.slice(dot + 1), legacy: true };
  }
  const transition = rules.get(`transition.${id}`);
  if (transition && key === undefined)
    return { rule: transition, legacy: true };
  if (!id.includes(".") && key === undefined) return { label: true };
  return { error: `cites unknown rule ${cite}` };
}

const bump = (counts: Map<string, number>, file: string): void => {
  counts.set(file, (counts.get(file) ?? 0) + 1);
};

function refusal(answer: unknown): unknown {
  const refused = (answer as { refused?: unknown } | undefined)?.refused;
  return (refused as { code?: unknown } | undefined)?.code ?? refused;
}

// The codes a data check refuses with: a pure row's answer, or any step of
// a stepped row whose expectation is a refusal (`refused`, one code or a
// list of the codes allowed).
function refusals(check: Check): unknown[] {
  const steps = check.value?.steps;
  const stepped = Array.isArray(steps)
    ? steps.flatMap((step: unknown) => {
        const code = refusal(step);
        return Array.isArray(code)
          ? code.map((one) => refusal({ refused: one }))
          : [code];
      })
    : [];
  return [refusal(check.answer), ...stepped];
}

export const isData = (check: Check): boolean =>
  check.kind === "row" || check.kind === "scenario";

// The refusal code a case states: its `code`, or an answer that is one
// code in backticks (`LeaseLost`, `not-found`; not a value).
export const codeOf = (one: { answer?: string; code?: string }): string =>
  one.code ?? /^`([A-Za-z][\w-]*)`$/u.exec(one.answer ?? "")?.[1] ?? "";

function citing(index: Index, joined: Joined, check: Check): void {
  let resolved = 0;
  for (const cite of [...check.cites, ...check.older]) {
    const found = resolve(index, cite);
    const at = check.identity;
    if ("error" in found) {
      joined.problems.push(`${at}: ${found.error}`);
      continue;
    }
    const older = check.older.includes(cite);
    if ("label" in found || found.legacy || older)
      bump(joined.legacy, check.file);
    if ("label" in found) continue;
    resolved++;
    const { rule, key } = found;
    joined.checksOf.set(rule.id, [
      ...(joined.checksOf.get(rule.id) ?? []),
      check,
    ]);
    const held = key === undefined ? undefined : partOf(rule, key);
    const code = held ? codeOf(held) : "";
    if (code && isData(check) && !refusals(check).includes(code)) {
      joined.problems.push(
        `${at}: cites ${cite}, which refuses ${code}, and does not`,
      );
    }
  }
  if (isData(check) && resolved === 0) bump(joined.uncited, check.file);
}

// Each `r[id]` a sentence or an outline names.
export function textCitations(text: string): string[] {
  return [...text.matchAll(/(?<![\w`])r\[([^\]]+)\]/gu)].map(
    ([, id]) => id ?? "",
  );
}

// Gate 2: a `must` rule a check, its type or `unchecked` backs.
function unbacked(rules: readonly Rule[], joined: Joined): string[] {
  return rules.flatMap((rule) => {
    const backing = joined.checksOf.get(rule.id) ?? [];
    const checked = backing.some((check) => check.kind !== "guide");
    if (rule.unobservable && backing.some((check) => isData(check))) {
      return [
        `${rule.file}: r[${rule.id}] is unobservable, and a row shows it`,
      ];
    }
    const said = rule.type ?? rule.unchecked ?? rule.unobservable;
    return rule.level === "must" && !checked && !said
      ? [`${rule.file}: r[${rule.id}] has no check, no type and no unchecked`]
      : [];
  });
}

export function judge(
  rules: readonly Rule[],
  checks: readonly Check[],
  retired: ReadonlySet<string>,
  texts: readonly { where: string; text: string }[],
): Joined {
  const joined: Joined = {
    checksOf: new Map(),
    legacy: new Map(),
    uncited: new Map(),
    problems: [],
  };
  const seen = new Set<string>();
  for (const rule of rules) {
    for (const id of [rule.id, ...(rule.was ?? [])]) {
      if (seen.has(id))
        joined.problems.push(`${rule.file}: duplicate id r[${id}]`);
      if (retired.has(id))
        joined.problems.push(`${rule.file}: retired id r[${id}] is live`);
      seen.add(id);
    }
  }
  const index = indexOf(rules, retired);
  for (const check of checks) citing(index, joined, check);
  for (const { where, text } of texts) {
    for (const id of textCitations(text)) {
      const found = resolve(index, id);
      if ("error" in found)
        joined.problems.push(`${where}: r[${id}] ${found.error}`);
      else if (!("rule" in found)) {
        joined.problems.push(`${where}: r[${id}] names no rule`);
      }
    }
  }
  joined.problems.push(...unbacked(rules, joined));
  if (ROWS_MIGRATED) {
    for (const [file, n] of joined.legacy)
      joined.problems.push(`${file}: ${n} citation(s) not in the target form`);
    for (const [file, n] of joined.uncited)
      joined.problems.push(`${file}: ${n} row(s) cite no rule`);
  }
  return joined;
}
