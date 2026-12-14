import { expect, test } from "bun:test";
import {
  corpusValidator,
  readManifest,
  valuesOf,
  type Row,
} from "../conformance/manifest.ts";

// The stored workflow's schema agrees with the loader on every stored row
// (sdk.stored.schema): what loads fits it, and what is refused for its
// structure does not.

const SCHEMA = "schemas/workflow-stored.schema.json";
const STRUCTURAL = new Set(["not-a-workflow", "field", "kind"]);
const validator = corpusValidator();

const rows = readManifest()
  .files.filter((file) => file.subject === "sdk.workflow.load")
  .flatMap((file) => valuesOf(file.path) as Row[]);

const fits = (row: Row): boolean =>
  validator.check(SCHEMA, (row.given as { workflow: unknown }).workflow)
    .length === 0;

const refusedAs = (row: Row): string | undefined =>
  (row.answer as { refused?: { code: string } }).refused?.code;

test("every stored workflow a row loads fits workflow-stored.schema.json [sdk.stored.schema]", () => {
  const loaded = rows.filter((row) => refusedAs(row) === undefined);
  expect(loaded.length).toBeGreaterThan(0);
  expect(loaded.filter((row) => !fits(row)).map((row) => row.id)).toEqual([]);
});

test("no stored workflow a row refuses as not-a-workflow, field or kind fits workflow-stored.schema.json [sdk.stored.schema]", () => {
  const refused = rows.filter((row) => STRUCTURAL.has(refusedAs(row) ?? ""));
  expect(refused.length).toBeGreaterThan(0);
  expect(refused.filter((row) => fits(row)).map((row) => row.id)).toEqual([]);
});
