import type { Parsed } from "../events/schema.ts";

// A ref names a value outside the event that carries it: a run's output, a
// child's input, a step's output. Values travel inline: `text:<string>`
// for prose and `json:<JSON>` for anything structured. A later scheme is a
// new prefix here.

const TEXT = "text:";
const JSON_PREFIX = "json:";

export function textRef(text: string): { ref: string } {
  return { ref: `${TEXT}${text}` };
}

export function jsonRef(value: unknown): { ref: string } {
  return { ref: `${JSON_PREFIX}${JSON.stringify(value ?? null)}` };
}

export function readRef(ref: string): Parsed<unknown> {
  if (ref.startsWith(TEXT)) return { ok: true, value: ref.slice(TEXT.length) };
  if (ref.startsWith(JSON_PREFIX)) {
    try {
      return { ok: true, value: JSON.parse(ref.slice(JSON_PREFIX.length)) };
    } catch (error) {
      return { ok: false, issues: [(error as Error).message] };
    }
  }
  return { ok: false, issues: [`not a text: or json: ref: ${ref}`] };
}

// The value a ref names, for the read sites that only want the value:
// undefined for no ref, and the ref string itself for one `readRef` cannot
// read, so nothing is lost.
export function refValue(ref?: { ref: string }): unknown {
  if (ref === undefined) return undefined;
  const value = readRef(ref.ref);
  return value.ok ? value.value : ref.ref;
}
