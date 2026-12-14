// A JSON value in its RFC 8785 canonical form (JCS): object keys sorted by
// their UTF-16 code units, no whitespace, numbers and strings as
// ECMAScript serializes them. Every size the protocol counts is the UTF-8
// length of this text, so writers that format numbers
// or order keys their own way still count alike.
export function jcs(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item: unknown) => (item === undefined ? "null" : jcs(item))).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .toSorted();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${jcs(record[key])}`).join(",")}}`;
}

const encoder = new TextEncoder();

// The UTF-8 bytes of `value`'s JCS: the size a node counts.
export function jcsBytes(value: unknown): number {
  return encoder.encode(jcs(value)).length;
}

// The longest prefix of `items` whose JCS bytes sum to at most `maxBytes`,
// and never less than the first item, so a reader with a bounded buffer
// always makes progress: an item larger than the bound is answered alone
//.
export function withinBytes<T>(items: readonly T[], maxBytes?: number): T[] {
  if (maxBytes === undefined) return [...items];
  let total = 0;
  const kept: T[] = [];
  for (const item of items) {
    total += jcsBytes(item);
    if (kept.length > 0 && total > maxBytes) break;
    kept.push(item);
  }
  return kept;
}
