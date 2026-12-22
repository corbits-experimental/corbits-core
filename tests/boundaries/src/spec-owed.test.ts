// The gate's two rules on what the rows owe: a rule none can show says why,
// and one none shows yet is on spec/owed.txt, which only shrinks.

import { afterAll, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import {
  checked,
  cited,
  ID,
  made,
  record,
  run,
  TESTS,
  titled,
  workspace,
} from "./spec-workspace.ts";

afterAll(() => {
  for (const root of made) rmSync(root, { recursive: true, force: true });
});

test("2: an unobservable rule needs no check, and fails once a row shows it", () => {
  const absent = record({ unobservable: "an absence" });
  expect(checked([absent], {})).not.toContain("has no check");
  expect(checked([absent])).toContain(
    `r[${ID}] is unobservable, and a row shows it`,
  );
  expect(
    checked([record({ unobservable: "an absence", unchecked: "a demo" })]),
  ).toContain(`r[${ID}] is unchecked or unobservable, never both`);
});

test("6: a rule no row shows fails unless it is owed, and build drops it once a row does", () => {
  const owed = { "spec/owed.txt": `${ID}\n` };
  const titles = { [TESTS]: titled("") };
  expect(checked([record()], { ...titles, ...owed })).not.toContain("data row");
  expect(checked([record()], { ...titles, "spec/owed.txt": "" })).toContain(
    `r[${ID}] has no data row`,
  );
  const paid = workspace([record()], { ...cited, ...owed });
  expect(run(paid, "check").said).toContain(`r[${ID}] is owed no row`);
  expect(run(paid, "build").ok).toBe(true);
  expect(run(paid, "check").said).not.toContain("owed no row");
});
