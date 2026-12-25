import { isRecord } from "../definition/json.ts";
import { refusal } from "./refusal.ts";
import { FIELDS, type Kind } from "./steps.ts";

// The form of what a stored workflow holds as data, which code has from its
// types and a document from nobody: what `workflow-stored.schema.json` says
// of each field, refused here before anything reads it. A count is checked
// with the workflow, as in code.

const FORMS =
  "a selector is one of { from: path }, { literal: value }, { object: { key: selector } }, { list: [selector] }, { firstOf: [selector] }, { equals: [a, b] }, { merge: [selector] }";

const isText = (value: unknown): boolean =>
  typeof value === "string" && value !== "";
const isTexts = (value: unknown): boolean =>
  Array.isArray(value) && value.every((one) => typeof one === "string");

// Whether a list of selectors is one, and long enough for its key.
function isEach(value: unknown, least = 0, most = Infinity): boolean {
  if (!Array.isArray(value)) return false;
  if (value.length < least || value.length > most) return false;
  return value.every((one) => isSelector(one));
}

export function isSelector(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const [entry, ...more] = Object.entries(value);
  if (entry === undefined || more.length > 0) return false;
  const [key, held] = entry;
  switch (key) {
    case "from":
      return typeof held === "string";
    case "literal":
      return true;
    case "object":
      return isRecord(held) && Object.values(held).every((v) => isSelector(v));
    case "list":
    case "merge":
      return isEach(held);
    case "firstOf":
      return isEach(held, 1);
    case "equals":
      return isEach(held, 2, 2);
    default:
      return false;
  }
}

function need(ok: boolean, field: string, is: string, value: unknown): void {
  if (ok) return;
  throw refusal(`${field} is ${is}, got ${JSON.stringify(value)}`, "field");
}

export function checkSelector(field: string, value: unknown): void {
  need(isSelector(value), field, `a selector, and ${FORMS}`, value);
}

// `retry` and `wait` hold fields of their own, all of them needed.
function checkHeld(
  field: string,
  value: unknown,
  forms: readonly (readonly string[])[],
): void {
  const keys = isRecord(value) ? Object.keys(value) : [];
  const fits = forms.some(
    (form) =>
      form.length === keys.length && form.every((k) => keys.includes(k)),
  );
  const said = forms.map((form) => `{ ${form.join(", ")} }`).join(" or ");
  need(isRecord(value) && fits, field, `${said} and nothing more`, value);
}

type Check = (field: string, value: unknown) => void;
const text: Check = (field, value) =>
  need(isText(value), field, "a name", value);
const texts: Check = (field, value) =>
  need(isTexts(value), field, "a list of names", value);

const CHECKS: Readonly<Record<string, Check>> = {
  after: texts,
  input: checkSelector,
  when: checkSelector,
  onFailure: text,
  compensate: text,
  pools: texts,
  pool: (field, value) => {
    if (typeof value !== "string") checkSelector(field, value);
  },
  subject: (field, value) =>
    need(typeof value === "string", field, "text", value),
  retry: (field, value) => checkHeld(field, value, [["attempts", "backoffMs"]]),
  wait: (field, value) => {
    checkHeld(field, value, [["forMs"], ["until"]]);
    const { until } = value as { until?: unknown };
    if (until !== undefined) checkSelector("until", until);
  },
  while: text,
  carry: text,
  where: text,
};

// What names a thing by its own key is a name, but for a director, which may
// be read as the step starts, and what holds steps.
const NAMED: ReadonlySet<string> = new Set([
  "tool",
  "send",
  "call",
  "receive",
  "compute",
]);

// The fields a kind cannot do without, beside the key that names it.
const NEEDED: Partial<Record<Kind, readonly string[]>> = {
  loop: ["while", "maxIterations"],
};

// Refuses a step whose fields are not of their kind and form.
export function checkForm(
  kind: Kind,
  doc: Record<string, unknown>,
  placed: ReadonlySet<string>,
): void {
  for (const [field, value] of Object.entries(doc)) {
    if (!Object.hasOwn(FIELDS[kind], field) && !placed.has(field)) {
      throw refusal(`a ${kind} step takes no field ${field}`, "field");
    }
    if (field === kind && NAMED.has(kind)) text(field, value);
    else CHECKS[field]?.(field, value);
  }
  for (const field of NEEDED[kind] ?? []) {
    if (!Object.hasOwn(doc, field)) {
      throw refusal(`a ${kind} step needs a ${field}`, "field");
    }
  }
}

export function checkTools(tools: unknown): void {
  const ok = typeof tools === "string" || isTexts(tools);
  need(ok, "tools", "a name or a list of names", tools);
}

// The refs a director read as the step starts may be.
export const checkRefs = (refs: unknown): void => texts("refs", refs);
