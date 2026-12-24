import { type } from "arktype";
import { safeInteger } from "./misc.ts";

// The protocol constrains only the character set; minting and uniqueness
// belong to whoever creates the id. Each id type is a plain
// string: the schema checks one where it enters (a parse, an append, a port
// edge), and the name says which id a field holds.
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/u;
const id = type(ID_PATTERN);

export type RunId = string;
export const RunId = id;
export type EventId = string;
export const EventId = id;
export type IntentId = string;
export const IntentId = id;
export type StepId = string;
export const StepId = id;
export type TimerId = string;
export const TimerId = id;
export type SignalId = string;
export const SignalId = id;
export type GateId = string;
export const GateId = id;
export type SidecarId = string;
export const SidecarId = id;
export type CredentialHandle = string;
export const CredentialHandle = id;

export function isId(value: string): boolean {
  return ID_PATTERN.test(value);
}

// The partition of input ids only a node mints: a fired
// timer's, a child's end's and a parent's cancel's, so no caller can take
// the id the node's own input will need, and a caller's own ids (such as
// `cancel-order-7`) stay theirs.
export const NODE_IDS = "_";

// A name is what a person types to call something, a director's ref among
// them. One spelling per name, compared byte for byte, so
// no case or Unicode folding decides who a grant covers; `/` groups names
// into a tree a pattern can cover; `*`, `:` and `@` are left to patterns
// and access words. `[/]`, not `\/`, keeps the published pattern in the
// portable subset.
const NAME_PATTERN = /^[a-z0-9-]+(?:[/][a-z0-9-]+)*$/u;
const NAME_LENGTH = 100;

export type Name = string;
export const Name = type(NAME_PATTERN)
  .and("string <= 100")
  .describe(
    "a name: lowercase letters, digits and -, in segments joined by /, at most 100 characters",
  );

// An executor is named by the credential it calls a node with,
// so its id is a name an operator typed.
export type ExecutorId = string;
export const ExecutorId = Name;

// Why a name, a pattern or an access word is refused, as a code the
// conformance vectors pin (`names/refused.jsonl`) and a sentence a
// configuration error can show as it stands.
export type NameReason =
  | "empty"
  | "too-long"
  | "empty-segment"
  | "wildcard"
  | "uppercase"
  | "character"
  | "wildcard-in-segment"
  | "wildcard-not-last"
  | "no-kind"
  | "kind"
  | "not-an-id";

const REASONS: Readonly<Record<NameReason, string>> = {
  empty: "it is empty",
  "too-long": `it is over ${String(NAME_LENGTH)} characters`,
  "empty-segment": "it has an empty segment: a leading, trailing or doubled /",
  wildcard: "it holds a *, which only a pattern may",
  uppercase: "it holds an uppercase letter, and names are lowercase",
  character: "it holds a character other than a-z, 0-9, - and /",
  "wildcard-in-segment":
    "a * stands alone, as the whole pattern or its last segment (P/*)",
  "wildcard-not-last": "only the last segment may be *",
  "no-kind": "it has no kind: a word is kind:value",
  kind: "its kind is not a lowercase letter and up to 31 more of a-z, 0-9 and -",
  "not-an-id": "its value is not an id: 1 to 128 letters, digits, _ and -",
};

export interface NameRefusal {
  readonly reason: NameReason;
  readonly message: string;
}

type Grammar = "name" | "pattern" | "word" | "word pattern";

// `value` without a URL's user information, since a value put where a name
// belongs may be an address with its password, and the message goes to logs.
// A word's own `@` names a pool, so a word is read so only when it is a URL.
function shown(grammar: Grammar, value: string): string {
  const word = grammar === "word" || grammar === "word pattern";
  if (word && !value.includes("://")) return value;
  const parts = value.split("@");
  const host = parts.pop() ?? "";
  const kept = parts.map((part) => part.slice(0, part.lastIndexOf("/") + 1));
  return [...kept.map((part) => `${part}…`), host].join("@");
}

function refused(
  grammar: Grammar,
  value: string,
  reason: NameReason,
): NameRefusal {
  const quoted = JSON.stringify(shown(grammar, value));
  const message = `${quoted} is not a ${grammar}: ${REASONS[reason]}`;
  return { reason, message };
}

const UPPERCASE = /[A-Z]/u;

// Length is judged last, on a value already wholly in [a-z0-9-/], where
// characters, bytes and UTF-16 units agree, so no encoding decides it.
function nameReason(value: string): NameReason | undefined {
  if (value === "") return "empty";
  if (value.split("/").includes("")) return "empty-segment";
  if (value.includes("*")) return "wildcard";
  if (UPPERCASE.test(value)) return "uppercase";
  if (!NAME_PATTERN.test(value)) return "character";
  return value.length > NAME_LENGTH ? "too-long" : undefined;
}

// `*`, a name, or a name and `/*`: every name strictly under it.
function patternReason(value: string): NameReason | undefined {
  if (value === "*") return undefined;
  const segments = value.split("/");
  const at = segments.findIndex((segment) => segment.includes("*"));
  if (at === -1) return nameReason(value);
  if (segments[at] !== "*") return "wildcard-in-segment";
  if (at !== segments.length - 1) return "wildcard-not-last";
  const under = segments.slice(0, -1).join("/");
  return under === "" ? "empty-segment" : nameReason(under);
}

export function isName(value: string): boolean {
  return nameReason(value) === undefined;
}

export function nameRefusal(value: string): NameRefusal | undefined {
  const reason = nameReason(value);
  return reason && refused("name", value, reason);
}

export function isPattern(value: string): boolean {
  return patternReason(value) === undefined;
}

export function patternRefusal(value: string): NameRefusal | undefined {
  const reason = patternReason(value);
  return reason && refused("pattern", value, reason);
}

// `P/*` covers what is under P and never P itself, so a grant for a team's
// directors is not also one for a director the team happens to be named.
export function matchName(pattern: string, name: string): boolean {
  if (!isName(name) || !isPattern(pattern)) return false;
  if (pattern === "*") return true;
  return pattern.endsWith("/*")
    ? name.startsWith(pattern.slice(0, -1))
    : pattern === name;
}

// An access word, `kind:value`: who asks, what they ask
// to do and what to. A director word may say the pool it is in,
// `director:<name>@<pool>`.
export interface Word {
  readonly kind: string;
  readonly value: string;
  readonly pool?: Name;
}

const KIND = /^[a-z][a-z0-9-]{0,31}$/u;

// What each kind the protocol words holds; the value of any other kind,
// `tool:` among them, is the caller's own, matched only whole.
type Value = "name" | "pooled" | "id" | "opaque";
const VALUES: ReadonlyMap<string, Value> = new Map<string, Value>([
  ["director", "pooled"],
  ["agent", "name"],
  ["workflow", "name"],
  ["run", "id"],
]);

function split(word: string): Word | undefined {
  const colon = word.indexOf(":");
  if (colon === -1) return undefined;
  const kind = word.slice(0, colon);
  const rest = word.slice(colon + 1);
  const at = rest.indexOf("@");
  return VALUES.get(kind) !== "pooled" || at === -1
    ? { kind, value: rest }
    : { kind, value: rest.slice(0, at), pool: rest.slice(at + 1) };
}

// A pattern of a kind whose value is no name is `*` or the value itself.
function valueReason(
  of: Value,
  value: string,
  pattern: boolean,
): NameReason | undefined {
  if (of === "name" || of === "pooled") {
    return pattern ? patternReason(value) : nameReason(value);
  }
  if (pattern && value === "*") return undefined;
  if (value === "") return "empty";
  if (value.includes("*")) return pattern ? "wildcard-in-segment" : "wildcard";
  return of === "id" && !isId(value) ? "not-an-id" : undefined;
}

function wordReason(value: string, pattern: boolean): NameReason | undefined {
  if (pattern && value === "*") return undefined;
  const word = split(value);
  if (word === undefined) return "no-kind";
  if (!KIND.test(word.kind)) return "kind";
  const of = VALUES.get(word.kind) ?? "opaque";
  return (
    valueReason(of, word.value, pattern) ??
    (word.pool === undefined
      ? undefined
      : valueReason("name", word.pool, pattern))
  );
}

export function parseWord(
  value: string,
):
  | { readonly ok: true; readonly word: Word }
  | { readonly ok: false; readonly refusal: NameRefusal } {
  const reason = wordReason(value, false);
  const word = split(value);
  if (reason === undefined && word !== undefined) return { ok: true, word };
  return { ok: false, refusal: refused("word", value, reason ?? "no-kind") };
}

// `*`, or a word whose value is a pattern: a name pattern for a kind whose
// value is a name, else `*` or the value. A director word pattern without
// `@` covers only words without one; `@*` covers every pool.
export function wordPatternRefusal(value: string): NameRefusal | undefined {
  const reason = wordReason(value, true);
  return reason && refused("word pattern", value, reason);
}

export function matchWord(pattern: string, word: string): boolean {
  const parsed = parseWord(word);
  if (!parsed.ok || wordPatternRefusal(pattern)) return false;
  if (pattern === "*") return true;
  const { kind, value, pool } = parsed.word;
  const wanted = split(pattern);
  if (wanted?.kind !== kind) return false;
  const of = VALUES.get(kind) ?? "opaque";
  if (of === "opaque" || of === "id") {
    return wanted.value === "*" || wanted.value === value;
  }
  if (!matchName(wanted.value, value)) return false;
  if (wanted.pool === undefined) return pool === undefined;
  return pool !== undefined && matchName(wanted.pool, pool);
}

// A run's lease is numbered: 1 for its first, and each acquire one more than
// the last, so a log store fences out a writer whose lease was handed over
// by comparing numbers.
export const LeaseNumber = safeInteger(1);
