// A model reads text or an object; anything else is put in `{ value }`, and so is an object that has only
// that key, which makes reading it back certain.
const isBare = (v: unknown): boolean =>
  typeof v === "string" ||
  (typeof v === "object" &&
    v !== null &&
    !Array.isArray(v) &&
    !(Object.keys(v).length === 1 && "value" in v));
export const wrapped = (v: unknown): unknown => (isBare(v) ? v : { value: v });
// A list as it stands is blocks: from content(..), or from an answer given by an older program.
export const unwrapped = (v: unknown): unknown =>
  isBare(v) || v === null || typeof v !== "object" || !("value" in v)
    ? v
    : v.value;

/** What of `T` a log holds as a tool's answer, where a stored workflow reads it by its path. */
export type Logged<T> = unknown extends T
  ? unknown
  : T extends string
    ? T
    : T extends readonly unknown[] | number | boolean | null
      ? { readonly value: T }
      : [keyof T] extends ["value"]
        ? { readonly value: T }
        : T;
