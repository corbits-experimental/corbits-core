import {
  corpusValidator,
  readManifest,
  valuesOf,
  type ManifestFile,
  type Row,
} from "./manifest.ts";
import { match, type Matching } from "./match.ts";
import type { ReportLine } from "./report.ts";
import type { Validator } from "./validate.ts";
import { RUN_SUBJECTS } from "./subjects-runs.ts";
import { VALUE_SUBJECTS } from "./subjects-values.ts";
import { VERDICT_SUBJECTS } from "./subjects-verdicts.ts";
import { MORE_SUBJECTS } from "./subjects-more.ts";

// The reference runner for pure rows: reads the manifest,
// refuses a row that breaks its file's schemas, asks a testee for the
// answer of the file's subject to the row's `given`, and matches it by the
// matching rule (match.ts). A testee is the reference's own functions in
// process, or another language's over stdio (scripts/rows.ts).

// What a testee answers one row: a value, a refusal by code, or that it
// does not implement the subject (the row is then skipped, never passed). One
// whose process ended has `died`, and the row fails.
export type TesteeAnswer =
  | { readonly answer: unknown }
  | { readonly refused: { readonly code: string } }
  | { readonly unsupported: string }
  | { readonly died: string };

export type Testee = (
  subject: string,
  given: unknown,
) => TesteeAnswer | Promise<TesteeAnswer>;

const SUBJECTS: Readonly<Record<string, (given: never) => unknown>> = {
  ...VALUE_SUBJECTS,
  ...RUN_SUBJECTS,
  ...VERDICT_SUBJECTS,
  ...MORE_SUBJECTS,
};

// Every subject the reference implements.
export const REFERENCE_SUBJECTS: readonly string[] = Object.keys(SUBJECTS);

// The reference's functions as a testee. A subject that throws answers
// nothing a row can match, so its row fails with the error as its reason;
// one that answers a promise (an integrity scheme) is awaited.
export const referenceTestee: Testee = async (subject, given) => {
  const judge = SUBJECTS[subject];
  if (judge === undefined) return { unsupported: `no subject ${subject}` };
  return { answer: await judge(given as never) };
};

// The answer a row is matched against: a testee's top-level refusal is the
// same as an answer `{refused: {code}}`.
const answerOf = (got: TesteeAnswer): unknown =>
  "refused" in got
    ? { refused: got.refused }
    : (got as { answer: unknown }).answer;

// The report line of `row` of `file` given what the testee answered.
export function judgeRow(
  file: ManifestFile,
  row: Row,
  got: TesteeAnswer,
): ReportLine {
  const line = { row: rowKey(file, row), rules: row.rules };
  if ("unsupported" in got) {
    return { ...line, result: "skipped", reason: got.unsupported };
  }
  if ("died" in got) return { ...line, result: "fail", reason: got.died };
  const matching: Matching = file.matching ?? "exact";
  const miss = match(row.answer, answerOf(got), { matching });
  if (miss === undefined) return { ...line, result: "pass" };
  const reason = `at ${miss.at || "/"} ${miss.why}: expected ${JSON.stringify(miss.expected)}, answered ${JSON.stringify(miss.actual)}`;
  return { ...line, result: "fail", reason };
}

// A row's name in a report: its file without the extension, then its id.
export const rowKey = (file: ManifestFile, row: Row): string =>
  `${file.path.replace(/\.jsonl$/u, "")}/${row.id}`;

async function ask(
  testee: Testee,
  subject: string,
  row: Row,
): Promise<TesteeAnswer> {
  try {
    return await testee(subject, row.given);
  } catch (error) {
    return { answer: { thrown: String(error) } };
  }
}

// A row's line: refused before it runs when it breaks its file's schemas.
async function checked(
  validator: Validator,
  file: ManifestFile,
  row: Row,
  testee: Testee,
): Promise<ReportLine> {
  const broken = file.schemas.flatMap((schema) => validator.check(schema, row));
  if (broken.length > 0) {
    const why = broken.map((e) => `${e.at} ${e.why}`).join("; ");
    const reason = `the row breaks its schema: ${why}`;
    return {
      row: rowKey(file, row),
      rules: row.rules ?? [],
      result: "fail",
      reason,
    };
  }
  return judgeRow(file, row, await ask(testee, file.subject ?? "", row));
}

// One report line per row of every pure and adapter file (or of `only`, by
// path), in manifest order.
export function runRows(
  testee: Testee,
  only?: ReadonlySet<string>,
): Promise<ReportLine[]> {
  const validator = corpusValidator();
  const files = readManifest().files.filter(
    (file) =>
      (file.family === "pure" || file.family === "adapter") &&
      (only?.has(file.path) ?? true),
  );
  // A testee answers each call by its id, so every row is asked at once and
  // the lines are kept in manifest and file order.
  const rows = files.flatMap((file) =>
    (valuesOf(file.path) as Row[]).map((row) => ({ file, row })),
  );
  return Promise.all(
    rows.map(({ file, row }) => checked(validator, file, row, testee)),
  );
}
