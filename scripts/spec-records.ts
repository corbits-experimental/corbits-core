// The rule records: one rule a line in
// packages/protocol/src/conformance/rules/<dir>/<area>.jsonl, the area the
// first part of the id. A record's shape is closed, and every field it
// needs is written on it: nothing is inherited from the lines around it.
// A line `{ area, title }` names an area instead of stating a rule.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseSync, type Expression } from "@swc/core";

export const RULES = "packages/protocol/src/conformance/rules";
// The ports (spelled as `PortName`), then the parties, then the roles
// common to many: every adapter, every implementation, a corpus runner.
export const PORT_ROLES: readonly string[] =
  "log-store lease inbox blobs crypto integrity access secrets inference tools isolation messaging".split(
    " ",
  );
export const ROLES: ReadonlySet<string> = new Set([
  ...PORT_ROLES,
  ..."executor director node hub client sdk durable reader operator".split(" "),
  ..."adapter any runner".split(" "),
]);
export const ID = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/u;

export interface Case {
  key: string;
  when: string;
  answer?: string;
  // The refusal code, bare; a row citing the case refuses with it.
  code?: string;
  message?: string;
  why?: string;
  unchecked?: string;
}

// An early return of a step: its own case, or the cases of an ordered
// rule spliced in (`use`), less those `except` names.
export type Exit =
  | { key: string; when: string; answer: string; code?: string }
  | { use: string; except?: string[] };

export interface Step {
  key: string;
  // At most 20 words; absent, the step says what its first rule says.
  does?: string;
  rules?: string[];
  exits?: Exit[];
  each?: string;
  repeat?: string;
}

export interface Rule {
  id: string;
  says?: string;
  why?: string;
  // Exports of the protocol whose declarations state the rule.
  type?: string | string[];
  cases?: Case[];
  // The first case that applies answers.
  ordered?: boolean;
  // The cases' headers, for a table that is not `when -> answer`.
  columns?: string[];
  steps?: Step[];
  // Rules that hold during every step.
  throughout?: string[];
  table?: { head: string[]; rows: string[][] };
  code?: { lang?: string; text: string };
  role: string | string[];
  level: "must" | "may";
  binds: "protocol" | "reference";
  // Ids the rule had before, which still resolve to it.
  was?: string[];
  unchecked?: string;
  // Why no finite check, in any language, can show the rule: an absence, a
  // statement about people, a cost. It is owed no row and counts in no share.
  unobservable?: string;
  // Where the record is kept; not written in it.
  dir: string;
  file: string;
}

type Judge = (value: unknown) => boolean;
const text: Judge = (value) => typeof value === "string" && value !== "";
const cell: Judge = (value) => typeof value === "string";
const strings: Judge = (value) =>
  Array.isArray(value) && value.every((one) => cell(one));
const ids: Judge = (v) => Array.isArray(v) && v.every((one) => text(one));
const listOf =
  (one: Judge): Judge =>
  (v) =>
    Array.isArray(v) && v.length > 0 && v.every((each) => one(each));
const shaped =
  (fields: Record<string, Judge>, ...required: string[]): Judge =>
  (value) =>
    typeof value === "object" &&
    value !== null &&
    required.every((field) => field in value) &&
    Object.entries(value).every(([field, held]) => fields[field]?.(held));
const CASE = shaped(
  {
    key: text,
    when: cell,
    answer: text,
    code: text,
    message: text,
    why: text,
    unchecked: text,
  },
  "key",
  "when",
);
const EXIT: Judge = (v) =>
  shaped(
    { key: text, when: text, answer: text, code: text },
    "key",
    "when",
  )(v) || shaped({ use: text, except: ids }, "use")(v);
const STEP = shaped(
  {
    key: text,
    does: text,
    rules: ids,
    exits: listOf(EXIT),
    each: text,
    repeat: text,
  },
  "key",
);
const role: Judge = (v) => typeof v === "string" && ROLES.has(v);
const FIELDS: Record<string, Judge> = {
  id: text,
  says: text,
  why: text,
  type: (v) => text(v) || (strings(v) && (v as string[]).length > 0),
  cases: listOf(CASE),
  ordered: (v) => v === true,
  columns: listOf(text),
  steps: listOf(STEP),
  throughout: listOf(text),
  table: shaped(
    {
      head: strings,
      rows: (v) => Array.isArray(v) && v.every((one) => strings(one)),
    },
    "head",
    "rows",
  ),
  code: shaped({ lang: text, text }, "text"),
  role: (v) => role(v) || listOf(role)(v),
  level: (v) => v === "must" || v === "may",
  binds: (v) => v === "protocol" || v === "reference",
  was: listOf((v) => text(v) && ID.test(String(v))),
  unchecked: text,
  unobservable: text,
};
const REQUIRED = ["id", "role", "level", "binds"];

export const typesOf = ({ type = [] }: Rule): string[] =>
  typeof type === "string" ? [type] : type;
export const rolesOf = ({ role: held }: Rule): string[] =>
  typeof held === "string" ? [held] : held;

// What is wrong with one record, if anything.
function faultsOf(held: Record<string, unknown>, name: string): string[] {
  const faults = [
    ...REQUIRED.filter((field) => !(field in held)).map((f) => `no "${f}"`),
    ...Object.entries(held)
      .filter(([field, value]) => !FIELDS[field]?.(value))
      .map(([field]) =>
        field in FIELDS ? `"${field}" is malformed` : `unknown "${field}"`,
      ),
  ];
  const id = String(held.id ?? "");
  if (!ID.test(id)) faults.push(`malformed id "${id}"`);
  else if (`${id.split(".")[0]}.jsonl` !== name) {
    faults.push(`${id} belongs in ${id.split(".")[0]}.jsonl`);
  }
  // A test's title or a row's name is never the statement.
  if (!held.says && !held.type && !held.cases) {
    faults.push(`r[${id}] states nothing: no says, type or cases`);
  }
  if (held.unchecked && held.unobservable) {
    faults.push(`r[${id}] is unchecked or unobservable, never both`);
  }
  return faults;
}

export interface Registry {
  rules: Rule[];
  titles: Map<string, string>;
  problems: string[];
}

export function readRegistry(root: string): Registry {
  const registry: Registry = { rules: [], titles: new Map(), problems: [] };
  if (!existsSync(join(root, RULES))) return registry;
  for (const dir of readdirSync(join(root, RULES)).toSorted()) {
    if (!existsSync(join(root, RULES, dir))) continue;
    for (const name of readdirSync(join(root, RULES, dir)).toSorted()) {
      if (name.endsWith(".jsonl")) readFile(root, dir, name, registry);
    }
  }
  return registry;
}

function readFile(
  root: string,
  dir: string,
  name: string,
  { rules, titles, problems }: Registry,
): void {
  const file = `${RULES}/${dir}/${name}`;
  const lines = readFileSync(join(root, file), "utf8").split("\n");
  lines.forEach((line, i) => {
    if (line.trim() === "") return;
    let held: Record<string, unknown>;
    try {
      held = JSON.parse(line) as Record<string, unknown>;
    } catch {
      problems.push(`${file}:${i + 1}: not JSON`);
      return;
    }
    if (typeof held.area === "string") {
      titles.set(held.area, String(held.title ?? held.area));
      return;
    }
    const faults = faultsOf(held, name);
    for (const fault of faults) problems.push(`${file}:${i + 1}: ${fault}`);
    if (faults.length === 0) {
      rules.push({ ...(held as unknown as Rule), dir, file });
    }
  });
}

const TRANSITIONS =
  "packages/protocol/src/internal/transition/transition-rules.ts";

const stringOf = (node: Expression | undefined): string =>
  node?.type === "StringLiteral" || node?.type === "Identifier"
    ? node.value
    : "";

// The validator's rules, which it keeps as code (TRANSITION_RULES): each
// is `transition.<key>`, and a row cites it by its key alone.
export function transitionRules(root: string): Rule[] {
  const path = join(root, TRANSITIONS);
  if (!existsSync(path)) return [];
  const module = parseSync(readFileSync(path, "utf8"), {
    syntax: "typescript",
  });
  const rules: Rule[] = [];
  JSON.stringify(module, (_key, value: unknown) => {
    const node = value as { type?: string; key?: Expression; value?: never };
    const call = node?.value as
      { type?: string; arguments?: { expression: Expression }[] } | undefined;
    if (node?.type === "KeyValueProperty" && call?.type === "CallExpression") {
      const [code, kinds, says] = (call.arguments ?? []).map((one) =>
        stringOf(one.expression),
      );
      if (code && kinds && says) {
        rules.push({
          id: `transition.${stringOf(node.key)}`,
          // The validator's own text cites sections; the rule does not.
          says: `${says.replaceAll(/,? ?§[\d.]+\)/gu, ")").replaceAll(" ()", "")} (refused \`${code}\`; judges ${kinds}).`,
          role: "any",
          level: "must",
          binds: "protocol",
          dir: "protocol",
          file: TRANSITIONS,
        });
      }
    }
    return value;
  });
  return rules;
}
