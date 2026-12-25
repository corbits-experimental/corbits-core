import { jcs } from "@corbits-experimental/core-protocol";

// One byte form of a JSON value, for anything that hashes or signs one: RFC
// 8785 (JCS) for the values an event holds. The value is taken as
// `JSON.stringify` writes it (a `toJSON` honoured, an `undefined` or
// function property left out, such an item `null`), since that is what a
// store keeps: a hash over anything else would not match the bytes read back.
export function canonicalJson(value: unknown): string {
  const json = JSON.stringify(value);
  return json === undefined ? "null" : jcs(JSON.parse(json));
}
