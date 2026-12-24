import { wasmAddress } from "../../durable.ts";
import type { Director } from "@corbits-experimental/core-protocol";
import type { ByName } from "./types.ts";

type Names = (value: object, where: string, key: string) => unknown;

function refused(where: string, what: string): never {
  throw new TypeError(
    `${where} holds ${what}, which no document can: a stored workflow has only names`,
  );
}
const child: Names = (value, where) => {
  const { ref, refs, hash } = value as ByName & Partial<Director>;
  if ("decide" in value) return ref;
  if (hash !== undefined) return refused(where, "a child's hash");
  return typeof ref === "string" ? ref : { ref, ...(refs ? { refs } : {}) };
};
const handle: Names = (value) =>
  (value as { kind: string }).kind.replace(/^(?:intent|input)\./u, "");
const code: Names = (value, where, key) =>
  wasmAddress(value)?.export ??
  refused(where, `a function (${key}) of its own`);

const NAMES: Readonly<Record<string, Names>> = {
  run: child,
  loop: child,
  call: handle,
  receive: handle,
  compute: code,
  while: code,
  carry: code,
  where: code,
  returns: (_, where) => refused(where, "an output shape"),
  map: (value, where) => documented(where, value),
  race: (value, where) =>
    Object.fromEntries(
      Object.entries(value as Record<string, object>).map(([name, one]) => [
        name,
        documented(`${where}: racer ${name}`, one),
      ]),
    ),
};

/** A step as a document has it: what it calls by name. */
export function documented(
  where: string,
  step: object,
): Record<string, unknown> {
  const entries = Object.entries(step).filter(([, v]) => v !== undefined);
  return Object.fromEntries(
    entries.map(([key, v]) => [
      key,
      NAMES[key]?.(v as object, where, key) ?? v,
    ]),
  );
}
