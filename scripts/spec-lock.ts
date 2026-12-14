// spec/lock.json: for each rule, a fingerprint of its statement (says,
// cases, type, table, code, and its steps and their order where it has
// them) and the checks that cited it, the guide among them, when a person
// last confirmed they show it. A changed statement, or a check citing a
// rule it was not confirmed for, fails the gate until `spec confirm
// <id|prefix.|*>` rewrites those entries; nothing rewrites the lock
// implicitly.

import type { Joined } from "./spec-gate.ts";
import type { Rule } from "./spec-records.ts";

export interface Entry {
  fingerprint: string;
  checks: string[];
}

export type Lock = Record<string, Entry>;

export function fingerprintOf(rule: Rule): string {
  const { says, cases, type, table, code } = rule;
  // A field older records lack joins the statement only where present, so
  // adding it to one rule leaves every other fingerprint as it was.
  const { ordered, columns, steps, throughout } = rule;
  const more = [ordered, columns, steps, throughout];
  const statement = JSON.stringify([
    says,
    cases,
    type,
    table,
    code,
    ...(more.some((one) => one !== undefined) ? more : []),
  ]);
  return new Bun.CryptoHasher("sha256")
    .update(statement)
    .digest("hex")
    .slice(0, 16);
}

function entryOf(rule: Rule, joined: Joined): Entry {
  const checks = (joined.checksOf.get(rule.id) ?? []).map((c) => c.identity);
  return {
    fingerprint: fingerprintOf(rule),
    checks: [...new Set(checks)].toSorted(),
  };
}

// `confirm` takes an id, or a prefix ending in `.`, or `*` for all.
export function confirmed(id: string, patterns: readonly string[]): boolean {
  return patterns.some(
    (one) =>
      one === "*" || one === id || (one.endsWith(".") && id.startsWith(one)),
  );
}

export function staleness(
  rules: readonly Rule[],
  joined: Joined,
  lock: Lock,
): string[] {
  const problems: string[] = [];
  for (const rule of rules) {
    const held = lock[rule.id];
    const now = entryOf(rule, joined);
    const at = `spec/lock.json: r[${rule.id}]`;
    if (!held) {
      problems.push(`${at} is not confirmed`);
      continue;
    }
    if (held.fingerprint !== now.fingerprint) {
      const n = held.checks.length;
      problems.push(
        `${at} changed its statement since its ${n} check(s) were confirmed`,
      );
    }
    const added = now.checks.filter((one) => !held.checks.includes(one));
    for (const one of added)
      problems.push(`${at} is cited by ${one}, not confirmed`);
  }
  return problems;
}

// The lock with each rule `patterns` names confirmed as it is now, and the
// entries of rules that are gone dropped.
export function confirm(
  rules: readonly Rule[],
  joined: Joined,
  lock: Lock,
  patterns: readonly string[],
): Lock {
  const next: Lock = {};
  for (const rule of rules.toSorted((a, b) => a.id.localeCompare(b.id))) {
    const held = lock[rule.id];
    if (confirmed(rule.id, patterns)) next[rule.id] = entryOf(rule, joined);
    else if (held) next[rule.id] = held;
  }
  return next;
}
