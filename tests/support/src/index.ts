// How a runnable TypeScript text (a README block, an example) says what it
// prints: every `console.log(...)` ends with `// <json>`, a JSON string
// standing for its text and any other JSON value for what Bun prints for
// it. The tests that run those texts check their stdout against this.

// Each call, on one line or wrapped over several, to the first `);` that
// ends a line; the comment is optional here so a call without one is
// reported rather than skipped.
const LOG = /^[ \t]*console\.log\([\s\S]*?\);(?: \/\/ (.+))?$/gmu;

// The lines `source` says it prints, in order.
export function expectedOutput(source: string): string[] {
  return [...source.matchAll(LOG)].flatMap((match) => {
    const comment = match[1];
    if (comment === undefined) {
      const line = source.slice(0, match.index).split("\n").length;
      throw new Error(
        `line ${String(line)}: console.log has no // expected comment`,
      );
    }
    const value: unknown = JSON.parse(comment);
    const text = typeof value === "string" ? value : Bun.inspect(value);
    return text.split("\n");
  });
}

const show = (line: string | undefined): string =>
  line === undefined ? "nothing" : JSON.stringify(line);

// Undefined when `stdout` is what `source` says it prints; else the first
// line that differs, as expected and as printed.
export function outputMismatch(
  source: string,
  stdout: string,
): string | undefined {
  const expected = expectedOutput(source);
  const actual = stdout === "" ? [] : stdout.trimEnd().split("\n");
  const length = Math.max(expected.length, actual.length);
  for (let index = 0; index < length; index += 1) {
    const want = expected[index];
    const got = actual[index];
    if (want !== got) {
      return `output line ${String(index + 1)}: expected ${show(want)}, printed ${show(got)}`;
    }
  }
  return undefined;
}
