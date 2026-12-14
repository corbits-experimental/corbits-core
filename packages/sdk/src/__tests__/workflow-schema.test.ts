import { readFileSync } from "node:fs";
import { expect, test } from "bun:test";
import { FIELDS, PLACEMENT } from "../internal/workflow/steps.ts";

// The stored workflow's schema, which every language reads, states the
// kinds and fields the loader takes (sdk.stored.schema): one source, checked.

interface Branch {
  readonly required: readonly string[];
  readonly properties: Readonly<Record<string, unknown>>;
}

const schema = JSON.parse(
  readFileSync(
    new URL(
      "../../../protocol/src/conformance/schemas/workflow-stored.schema.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as { $defs: Record<string, { oneOf: Branch[] }> };

// Each kind of a definition's branches, with the fields it takes.
const kinds = (def: string): Record<string, string[]> =>
  Object.fromEntries(
    (schema.$defs[def]?.oneOf ?? []).map((branch) => [
      branch.required[0],
      Object.keys(branch.properties).toSorted(),
    ]),
  );

const fields = (kind: keyof typeof FIELDS, placed: boolean): string[] =>
  [
    ...Object.keys(FIELDS[kind]),
    ...(placed ? PLACEMENT : []),
    ...(kind === "race" ? [] : ["timeoutMs"]),
  ].toSorted();

test("a stored step of each kind takes the fields the loader takes, placed or not [sdk.stored.schema][sdk.stored.step-kind]", () => {
  const all = Object.keys(FIELDS) as (keyof typeof FIELDS)[];
  expect(kinds("step")).toEqual(
    Object.fromEntries(all.map((kind) => [kind, fields(kind, true)])),
  );
  const items = all.filter((kind) => kind !== "map" && kind !== "race");
  expect(kinds("item")).toEqual(
    Object.fromEntries(items.map((kind) => [kind, fields(kind, false)])),
  );
});
