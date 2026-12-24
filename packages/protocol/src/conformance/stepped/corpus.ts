import {
  corpusValidator,
  readManifest,
  valuesOf,
  type ManifestFile,
} from "../manifest.ts";
import type { ReportLine } from "../report.ts";
import { TesteeDied } from "./died.ts";
import type { Hello, SteppedRow, Testee } from "./row.ts";
import { runRow } from "./run.ts";

// Every stepped row of the corpus (manifest family `stepped`), one at a
// time, on `testee`: one report line each, `<file>/<id>` as the pure rows
// have it. A row of a port the testee does not serve is skipped.
export async function runConversations(
  testee: Testee,
  only?: ReadonlySet<string>,
): Promise<ReportLine[]> {
  const hello = await orDied(testee.hello());
  const rows = readManifest()
    .files.filter(
      (file) => file.family === "stepped" && (only?.has(file.path) ?? true),
    )
    .flatMap((file) =>
      (valuesOf(file.path) as SteppedRow[]).map((row) => ({ file, row })),
    );
  // One row at a time: a testee holds one open port.
  return rows.reduce<Promise<ReportLine[]>>(async (previous, { file, row }) => {
    const lines = await previous;
    return [...lines, await lineOf(testee, hello, file, row)];
  }, Promise.resolve([]));
}

const validator = corpusValidator();

// A testee whose process ended fails the row, and those after it.
const orDied = <T>(asked: Promise<T>): Promise<T | TesteeDied> =>
  asked.catch((error: unknown) => {
    if (error instanceof TesteeDied) return error;
    throw error;
  });

async function lineOf(
  testee: Testee,
  hello: Hello | TesteeDied,
  file: ManifestFile,
  row: SteppedRow,
): Promise<ReportLine> {
  const base = { row: `${file.path}/${row.id}`, rules: row.rules };
  const broken = file.schemas.flatMap((s) => validator.check(s, row));
  if (broken.length > 0) {
    const why = broken.map((e) => `${e.at} ${e.why}`).join("; ");
    return { ...base, result: "fail", reason: `breaks its schema: ${why}` };
  }
  if (hello instanceof TesteeDied) {
    return { ...base, result: "fail", reason: hello.message };
  }
  if (!(hello.ports ?? []).includes(row.port)) {
    const reason = `the testee serves no ${row.port} port`;
    return { ...base, result: "skipped", reason };
  }
  const report = await orDied(runRow(row, testee, hello.offers ?? []));
  if (report instanceof TesteeDied) {
    return { ...base, result: "fail", reason: report.message };
  }
  const step = report.step === undefined ? "" : `step ${String(report.step)}: `;
  const why =
    report.message ?? report.missing?.map((m) => `requires ${m}`).join(", ");
  const reason = why === undefined ? {} : { reason: `${step}${why}` };
  return { ...base, result: report.result, ...reason };
}
