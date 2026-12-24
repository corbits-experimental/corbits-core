// oxlint-disable
// (Random JSON, whose types nobody knows: the rules for the packages' code
// are not meant for it.)

import stored from "../../../../packages/protocol/src/conformance/schemas/workflow-stored.schema.json" with { type: "json" };
import type { Json } from "./random-documents.ts";

const S: Json = stored;

// Whether a value fits the stored form's JSON Schema, as much of the dialect
// as that schema uses.
const at = (ref: string) =>
  ref
    .slice(2)
    .split("/")
    .reduce((o: any, k) => o[k], S);
const isO = (v: any) =>
  v !== null && typeof v === "object" && !Array.isArray(v);
export function fits(v: any, s: any = S): boolean {
  if (s === true) return true;
  if (s.$ref && !fits(v, at(s.$ref))) return false;
  if (s.type) {
    const t = s.type;
    const ok =
      t === "object"
        ? isO(v)
        : t === "array"
          ? Array.isArray(v)
          : t === "integer"
            ? Number.isInteger(v)
            : typeof v === t;
    if (!ok) return false;
  }
  if (s.oneOf && s.oneOf.filter((x: any) => fits(v, x)).length !== 1)
    return false;
  if (s.anyOf && !s.anyOf.some((x: any) => fits(v, x))) return false;
  if (s.minimum !== undefined && typeof v === "number" && v < s.minimum)
    return false;
  if (typeof v === "string") {
    if (s.minLength && v.length < s.minLength) return false;
    if (s.pattern && !new RegExp(s.pattern, "u").test(v)) return false;
  }
  if (Array.isArray(v)) {
    if (s.minItems && v.length < s.minItems) return false;
    if (s.maxItems !== undefined && v.length > s.maxItems) return false;
    if (s.items && !v.every((x) => fits(x, s.items))) return false;
  }
  if (isO(v)) {
    const ks = Object.keys(v);
    if (s.required?.some((k: string) => !Object.hasOwn(v, k))) return false;
    if (s.minProperties && ks.length < s.minProperties) return false;
    for (const k of ks) {
      const p =
        s.properties && Object.hasOwn(s.properties, k)
          ? s.properties[k]
          : undefined;
      if (p !== undefined) {
        if (!fits(v[k], p)) return false;
      } else if (s.additionalProperties === false) return false;
      else if (
        isO(s.additionalProperties) &&
        !fits(v[k], s.additionalProperties)
      )
        return false;
    }
  }
  return true;
}
