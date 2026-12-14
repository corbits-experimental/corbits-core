import { type } from "arktype";
import { excluding, safeInteger } from "../shapes/misc.ts";

// The spelling of module kinds. A module kind holds a
// colon, which no kernel kind ever does, so the two never overlap. A module
// name is never a class prefix: `intent:charge` would read as a decision of
// a module named `intent`.
const RESERVED = "(?:intent|outcome|input)";
const MODULE = "[a-z][a-z0-9-]*";
const NAME = "[a-z][A-Za-z0-9_-]*";

export const ModuleName = excluding(
  new RegExp(`^${MODULE}$`, "u"),
  new RegExp(`^${RESERVED}$`, "u"),
  "a module name that is not intent, outcome or input",
);

// A local name within a module: an event, op or input name.
export const LOCAL_NAME = new RegExp(`^${NAME}$`, "u");

// One spelling per class, `pattern` capturing the module and the local
// name, less the kinds whose module is reserved; a kind is of at most one.
export interface ModuleKindSpelling {
  readonly pattern: RegExp;
  readonly reserved: RegExp;
}

const spelling = (prefix: string): ModuleKindSpelling => ({
  pattern: new RegExp(`^${prefix}(${MODULE}):(${NAME})$`, "u"),
  reserved: new RegExp(`^${prefix}${RESERVED}:`, "u"),
});

export const MODULE_KINDS = {
  decision: spelling(""),
  intent: spelling("intent\\."),
  outcome: spelling("outcome\\."),
  input: spelling("input\\."),
} as const;

// The `{ name, version }` a `director.resolved` declares for each module its
// director carries.
export const ModuleRef = type({
  "+": "reject",
  name: ModuleName,
  version: safeInteger(1),
});
export type ModuleRef = typeof ModuleRef.infer;

// Whether a kind is a module's: a module kind holds a colon, which no
// kernel kind does.
export function isModuleKind(kind: string): boolean {
  return kind.includes(":");
}
