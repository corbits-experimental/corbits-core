// `--also "<command>"` testees: a subject the first testee
// does not hold is asked of each in turn, as an adapter's testee answers
// the adapter rows (manifest family `adapter`) the reference cannot.

import type { Testee } from "../src/conformance/rows.ts";

interface Attached {
  readonly testee: Testee;
  close(): void;
}

// `first`, and for a subject it answers `unsupported`, each of `rest` in turn.
export function chained(first: Testee, rest: readonly Testee[]): Testee {
  // Each next testee is asked only once the one before declines, so the
  // asking is a chain of promises, never all at once.
  return (subject, given) =>
    rest.reduce(
      async (asked, next) => {
        const got = await asked;
        return "unsupported" in got ? next(subject, given) : got;
      },
      first(subject, given),
    );
}

// `first` chained with a testee `spawn` starts for each `--also` of `args`.
export function withAlso(
  first: Testee,
  args: readonly string[],
  spawn: (command: string) => Attached,
): Attached {
  const commands = args.flatMap((arg, i) => {
    const command = args[i + 1];
    return arg === "--also" && command ? [command] : [];
  });
  const also = commands.map((command) => spawn(command));
  const testee = chained(
    first,
    also.map((one) => one.testee),
  );
  return {
    testee,
    close: () => {
      for (const one of also) one.close();
    },
  };
}
