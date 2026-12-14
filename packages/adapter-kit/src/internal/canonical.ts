// One byte form of a JSON value, for anything that hashes or signs one: RFC
// 8785 (JCS) for the values an event holds. Keys are sorted by UTF-16 code
// unit, which is what `<` compares, and strings and numbers are written as
// `JSON.stringify` writes them, which is what JCS specifies. The value is
// taken as `JSON.stringify` writes it (a `toJSON` honoured, an `undefined`
// or function property left out, such an item `null`), since that is what a
// store keeps: a hash over anything else would not match the bytes read
// back.
export function canonicalJson(value: unknown): string {
  const json = JSON.stringify(value);
  return json === undefined ? "null" : jcs(JSON.parse(json));
}

function jcs(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item: unknown) => jcs(item)).join(",")}]`;
  }
  const entries = Object.entries(value).toSorted(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  return `{${entries
    .map(([key, item]) => `${JSON.stringify(key)}:${jcs(item)}`)
    .join(",")}}`;
}
