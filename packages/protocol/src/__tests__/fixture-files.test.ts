import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";

// The fixture files as files: the golden logs, their states
// and the vector files, read line by line as another implementation would.

const DIR = new URL("../conformance/", import.meta.url);
const fixtureFiles = readdirSync(DIR, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".jsonl") && !file.startsWith("rules/"))
  .toSorted();
const linesOf = (file: string): string[] =>
  readFileSync(new URL(file, DIR), "utf8").replace(/\n$/u, "").split("\n");

function isJsonValue(line: string): boolean {
  try {
    return line.trim() !== "" && JSON.parse(line) !== undefined;
  } catch {
    return false;
  }
}

// Whether a row's answer refuses with more than its code.
function carriesMessage(line: string): boolean {
  const { answer } = JSON.parse(line) as { answer?: unknown };
  if (typeof answer !== "object" || answer === null) return false;
  const { refused } = answer as { refused?: unknown };
  if (refused === undefined) return false;
  const sentence =
    typeof refused === "object" && Object.keys(refused ?? {}).join() !== "code";
  return sentence || "message" in answer;
}

test("every golden log, state file and vector file under `conformance/` is JSON Lines: each of its lines is one JSON value, none blank [fixture.files]", () => {
  expect(fixtureFiles.length).toBeGreaterThan(80);
  expect(
    fixtureFiles.filter(
      (file) => !linesOf(file).every((line) => isJsonValue(line)),
    ),
  ).toEqual([]);
});

test("no row of a vector file carries a message: an answer that refuses holds its code and no sentence [fixture.vector.no-message]", () => {
  const vectors = fixtureFiles.filter(
    (file) => !/^(?:golden|states)\//u.test(file),
  );
  expect(vectors.length).toBeGreaterThan(25);
  expect(
    vectors.filter((file) =>
      linesOf(file).some((line) => carriesMessage(line)),
    ),
  ).toEqual([]);
});
