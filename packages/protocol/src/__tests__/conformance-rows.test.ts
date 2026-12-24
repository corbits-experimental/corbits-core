import { describe, expect, test } from "bun:test";
import { readManifest, valuesOf, type Row } from "../conformance/manifest.ts";
import { judgeRow, referenceTestee, runRows } from "../conformance/rows.ts";

// The reference against every pure row of the corpus (manifest.json), run
// as any other implementation's testee is: by the manifest, through the one
// matching rule, each row one line of the report.

const lines = await runRows(referenceTestee);
const byRow = new Map(lines.map((line) => [line.row, line]));

for (const file of readManifest().files) {
  // The SDK's rows run in packages/sdk, which provides their subjects.
  if (
    file.family !== "pure" ||
    file.requires?.some((c) => c === "sdk" || c === "durable")
  )
    continue;
  describe(file.path, () => {
    for (const value of valuesOf(file.path)) {
      const row = value as Row;
      const key = `${file.path.replace(/\.jsonl$/u, "")}/${row.id}`;
      test(row.name, () => {
        const line = byRow.get(key);
        expect(line?.reason ?? line?.result).toBe("pass");
      });
    }
  });
}

test("a row the reference answers otherwise fails, and one whose subject it lacks is skipped, never passed", async () => {
  const file = readManifest().files.find(
    (one) => one.path === "blobs/ranges.jsonl",
  );
  if (file === undefined) throw new Error("no blobs/ranges.jsonl");
  const row = valuesOf(file.path)[0] as Row;
  expect(judgeRow(file, row, { answer: { offset: 0, length: 9 } }).result).toBe(
    "fail",
  );
  expect(judgeRow(file, row, { unsupported: "no servedRange" }).result).toBe(
    "skipped",
  );
  expect(
    judgeRow(file, row, await referenceTestee(file.subject ?? "", row.given))
      .result,
  ).toBe("pass");
});
