import {
  corpusValidator,
  readManifest,
  valuesOf,
  type Row,
} from "./manifest.ts";
import { judgeRow } from "./rows.ts";

// Every row of every row file whose subject an implementation answers, as
// a case for any test runner: how a package outside the protocol (an
// adapter, whose subjects the reference testee cannot answer) runs the
// corpus's rows for the subjects it implements, judged as the row runner
// judges them (rows.ts).

// Answers one row's `given` as the subject does; a throw fails the row.
export type SubjectJudge = (given: never) => unknown;

export interface SubjectCase {
  readonly name: string;
  run(): Promise<void>;
}

export interface SubjectFile {
  readonly path: string;
  readonly subject: string;
  readonly cases: readonly SubjectCase[];
}

async function answerOf(judge: SubjectJudge, given: unknown) {
  try {
    return { answer: await judge(given as never) };
  } catch (error) {
    return { answer: { thrown: String(error) } };
  }
}

// The row files of the `pure` and `adapter` families whose subject is one of
// `judges`, in manifest order, each row a case that fails with the report's
// reason when the row breaks its schemas or the judge answers otherwise.
export function subjectCases(
  judges: Readonly<Record<string, SubjectJudge>>,
): SubjectFile[] {
  const validator = corpusValidator();
  return readManifest().files.flatMap((file) => {
    const judge = judges[file.subject ?? ""];
    const runs = file.family === "pure" || file.family === "adapter";
    if (judge === undefined || !runs) return [];
    const cases = (valuesOf(file.path) as Row[]).map((row) => ({
      name: row.name,
      run: async () => {
        const broken = file.schemas.flatMap((s) => validator.check(s, row));
        if (broken.length > 0) {
          throw new Error(
            `${row.id} breaks its schema: ${JSON.stringify(broken)}`,
          );
        }
        const line = judgeRow(file, row, await answerOf(judge, row.given));
        if (line.result !== "pass")
          throw new Error(`${line.row} ${line.reason ?? ""}`);
      },
    }));
    return [{ path: file.path, subject: file.subject ?? "", cases }];
  });
}
