import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import {
  corpusValidator,
  readManifest,
  schemaErrors,
  valuesOf,
} from "../conformance/manifest.ts";
import { Validator } from "../conformance/validate.ts";

// The corpus as data another language reads: every data file
// is in the manifest, every value satisfies the schemas the manifest names,
// and the manifest pins the protocol it was written for.

const DIR = new URL("../conformance/", import.meta.url);
const manifest = readManifest();
const validator = corpusValidator();

// Data files kept beside the corpus that are none of it: the rule registry
// (its own records), the schemas and the manifest themselves.
const NOT_CORPUS = /^(?:rules|cases|schemas)\/|^manifest\.json$/u;

test("the manifest satisfies its schema and pins this package's protocol version", () => {
  expect(validator.check("schemas/manifest.schema.json", manifest)).toEqual([]);
  const { version } = JSON.parse(
    readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
  ) as { version: string };
  expect(manifest.protocol).toBe(version);
});

test("every data file under conformance/ is in the manifest, and every file the manifest lists exists", () => {
  const files = readdirSync(DIR, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.jsonl?$/u.test(file) && !NOT_CORPUS.test(file))
    .toSorted();
  const listed = manifest.files.map((file) => file.path).toSorted();
  expect(files.filter((file) => !listed.includes(file))).toEqual([]);
  expect(listed.filter((file) => !files.includes(file))).toEqual([]);
  expect(new Set(listed).size).toBe(listed.length);
});

test("every value of every file satisfies each schema the manifest names for it", () => {
  const broken = manifest.files.flatMap((file) =>
    schemaErrors(validator, file).map(
      ({ index, errors }) =>
        `${file.path}:${String(index + 1)} ${JSON.stringify(errors)}`,
    ),
  );
  expect(broken).toEqual([]);
});

test("a row's id is unique in its file", () => {
  const repeated = manifest.files.flatMap((file) => {
    if (!file.schemas.includes("schemas/row.schema.json")) return [];
    const ids = valuesOf(file.path).map((row) => (row as { id: string }).id);
    return ids
      .filter((id, i) => ids.indexOf(id) !== i)
      .map((id) => `${file.path} ${id}`);
  });
  expect(repeated).toEqual([]);
});

test("a pure file names its subject and how its answers match; a row breaking the envelope is refused", () => {
  const pure = manifest.files.filter((file) => file.family === "pure");
  expect(pure.filter((file) => !file.subject || !file.matching)).toEqual([]);
  const row = { name: "no id", rules: [], given: 1, answer: 1 };
  expect(validator.check("schemas/row.schema.json", row)).toEqual([
    { at: "", why: "lacks id" },
  ]);
  const cite = {
    id: "x",
    name: "x",
    rules: ["rule.key.as-dots@http"],
    given: 1,
    answer: 1,
  };
  expect(validator.check("schemas/row.schema.json", cite).length).toBe(1);
});

test("a schema using a keyword the validator does not know is refused, never read as allowing everything", () => {
  const loose = new Validator(() => ({ type: "string", format: "date-time" }));
  expect(() => loose.check("any.json", "x")).toThrow("unknown keyword format");
});
