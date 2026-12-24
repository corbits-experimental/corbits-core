import type {
  Module,
  ToolDefinition,
} from "@corbits-experimental/core-protocol";
import { sha256Hex } from "./sha256.ts";
import { wasmAddress } from "./wasm.ts";

// `Director.hash`: the SHA-256 of a definition, so a hash names one
// definition and no other can be made to share it; `run.started` and a pin
// (`previous`) name a director by it.

interface HashedDirector {
  readonly ref: string;
  readonly hash: string;
  readonly decide: unknown;
}

function isDirector(value: object): value is HashedDirector {
  return (
    "decide" in value &&
    typeof value.decide === "function" &&
    "hash" in value &&
    typeof value.hash === "string"
  );
}

// A module's op or input handle, which a director's hash names by
// `<module>@<version>/<name>` and never by the schemas and functions it
// holds, so the hash stays data.
function isModulePart(value: object): value is { ref: string } {
  return (
    "ref" in value &&
    typeof value.ref === "string" &&
    "kind" in value &&
    "module" in value
  );
}

// Orders entries by key in code-unit order, so the order never depends on
// the locale.
export function byKey(
  [a]: readonly [string, unknown],
  [b]: readonly [string, unknown],
): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// Keys are sorted so authoring order never changes the hash. A nested director
// (a workflow step's child) contributes its own ref and hash, which already
// cover its definition, as `{ ref, hash }`: what a child named by its
// address writes, so a child held and one named hash alike. A function (a loop's `while`) is code: an arrow's
// source text stands in for it, and a wasm function's content address (its
// module's bytes and its export name).
export function definitionJson(value: unknown): string {
  if (value === undefined) return "null";
  if (
    (typeof value === "function" || typeof value === "object") &&
    value !== null &&
    isModulePart(value)
  ) {
    return JSON.stringify(value.ref);
  }
  if (typeof value === "function") {
    const address = wasmAddress(value);
    return address ? definitionJson(address) : JSON.stringify(value.toString());
  }
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => definitionJson(item)).join(",")}]`;
  }
  if (isDirector(value)) {
    return definitionJson({ ref: value.ref, hash: value.hash });
  }
  const entries = Object.entries(value)
    .filter(([, item]) => item !== undefined)
    .toSorted(byKey);
  return `{${entries
    .map(([key, item]) => `${JSON.stringify(key)}:${definitionJson(item)}`)
    .join(",")}}`;
}

export function definitionHash(kind: string, spec: unknown): string {
  return `sha256-${sha256Hex(`${kind}:${definitionJson(spec)}`)}`;
}

// A tool as the model sees it. A spec may hold a whole tool (a definition
// with its handler); only the definition reaches the hash and the request.
export function definitionOf(tool: ToolDefinition): ToolDefinition {
  const { name, description, inputSchema } = tool;
  return { name, description, inputSchema };
}

// How a spec's hash names a module it declares.
export function moduleRef(module: Pick<Module, "name" | "version">): string {
  return `${module.name}@${String(module.version)}`;
}
