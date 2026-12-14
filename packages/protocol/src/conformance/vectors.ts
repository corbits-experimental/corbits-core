import { readJsonl } from "./golden.ts";
import { readManifest } from "./manifest.ts";
import { match } from "./match.ts";

// A line of a pure-function vector file:
// `id` names the row for good, `name` says what it shows, `given` is what the
// function is called with, and `answer` what it must answer, or the code it
// must refuse with. `rules` cites the rules of the spec the row pins, each a
// literal id, a case as `rule.id#key`. No row carries a message: codes are
// protocol, sentences are each implementation's own.
export interface Vector<Given, Answer> {
  readonly id: string;
  readonly name: string;
  readonly rules?: readonly string[];
  // No row has carried a singular `rule` since the corpus's format 1; kept
  // so code written against the older rows still reads them.
  readonly rule?: string;
  // A parse row's group where it pins no one rule (fixture.parse.rule).
  readonly label?: string;
  readonly given: Given;
  readonly answer: Answer | { readonly refused: { readonly code: string } };
}

// One row of a vector file as a check: `run` throws when the judge answers
// otherwise.
export interface VectorCase {
  readonly name: string;
  run(): void;
}

const HERE = new URL("./", import.meta.url);

// The rows of `file`, a path under the conformance directory.
export function readVectors<Given, Answer>(
  file: string,
): Vector<Given, Answer>[] {
  return readJsonl(new URL(file, HERE)) as Vector<Given, Answer>[];
}

// Each row of `file` as a case that calls `judge` with the row's `given` and
// matches what it answers with the row's `answer` by the matching rule
// (match.ts), as the manifest says the file matches.
export function vectorCases<Given, Answer>(
  file: string,
  judge: (given: Given) => Vector<Given, Answer>["answer"],
): readonly VectorCase[] {
  const listed = readManifest().files.find((one) => one.path === file);
  const matching = listed?.matching ?? "exact";
  return readVectors<Given, Answer>(file).map((row) => ({
    name: row.name,
    run: () => {
      const got = judge(row.given);
      const miss = match(row.answer, got, { matching });
      if (miss !== undefined) {
        throw new Error(
          `${file} "${row.name}": at ${miss.at || "/"} ${miss.why}: answered ${JSON.stringify(got)}, the row says ${JSON.stringify(row.answer)}`,
        );
      }
    },
  }));
}
