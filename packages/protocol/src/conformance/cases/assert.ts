// Assertions that throw a plain Error, so the cases run under any test
// runner and import none.

export function check(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

// A key holding undefined is a key not there, as JSON sees it.
export function keys(record: Record<string, unknown>): string[] {
  return Object.keys(record).filter((key) => record[key] !== undefined);
}

// Structural equality as JSON sees it, so a store that drops absent
// optionals still compares equal.
export function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!isRecord(a) || !isRecord(b)) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const [ka, kb] = [keys(a), keys(b)];
  return ka.length === kb.length && ka.every((key) => same(a[key], b[key]));
}

export function equal(actual: unknown, expected: unknown, what: string): void {
  check(
    same(actual, expected),
    `${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
  );
}

function settled(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => "resolved",
    (error: unknown) => error,
  );
}

export async function rejects(
  promise: Promise<unknown>,
  what: string,
): Promise<void> {
  check((await settled(promise)) !== "resolved", `${what} did not reject`);
}

// Whether `actual` holds everything `pattern` does: every key of a pattern
// object, every item of a pattern array (same length), equal leaves.
export function holds(actual: unknown, pattern: unknown): boolean {
  if (!isRecord(pattern)) return same(actual, pattern);
  if (!isRecord(actual)) return false;
  if (Array.isArray(pattern)) {
    return (
      Array.isArray(actual) &&
      actual.length === pattern.length &&
      pattern.every((item, i) => holds(actual[i], item))
    );
  }
  return keys(pattern).every((key) => holds(actual[key], pattern[key]));
}

export function like(actual: unknown, pattern: unknown, what: string): void {
  check(
    holds(actual, pattern),
    `${what}: expected ${JSON.stringify(actual)} to hold ${JSON.stringify(pattern)}`,
  );
}
