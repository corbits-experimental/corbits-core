import { readFileSync } from "node:fs";
import type { Matching } from "./match.ts";
import { Validator, type SchemaError } from "./validate.ts";

// manifest.json: every data file of the corpus, the schemas its rows (or
// its whole value) must satisfy, and for a row file what runs it. A runner
// in any language starts here and needs nothing written in TypeScript.

// How a file is consumed:
// - `pure`: rows of a pure function, `subject`; any language runs them.
// - `adapter`: rows of an adapter's subject (a provider's transcripts, an
//   adapter's decisions); run as `pure` rows are, by a testee that holds
//   that adapter, and skipped by one that does not.
// - `harness`: rows whose `given` is whole data but which a running node,
//   worker or TLS peer answers, so they need that harness (`requires`).
// - `fixture`: rows that still name a world only a TypeScript test builds.
// - `golden`, `states`, `scenario`, `table`: data read whole, no row runner.
// - `stepped`: port conversations; `port`: port descriptions.
export type Family =
  | "pure"
  | "adapter"
  | "harness"
  | "fixture"
  | "golden"
  | "states"
  | "scenario"
  | "table"
  | "stepped"
  | "port";

export interface ManifestFile {
  readonly path: string;
  readonly family: Family;
  // Each a schema path; a row (or a whole JSON file) satisfies every one.
  readonly schemas: readonly string[];
  readonly subject?: string;
  readonly matching?: Matching;
  readonly requires?: readonly string[];
  // The rules a file read whole shows, as a row's: a golden log's states.
  readonly rules?: readonly string[];
  // Committed files the rows name by path from the repository's root, each
  // pinned by the hex SHA-256 of its bytes.
  readonly fixtures?: readonly {
    readonly path: string;
    readonly sha256: string;
  }[];
}

export interface Manifest {
  readonly format: 1;
  readonly protocol: string;
  readonly operators: 1;
  readonly capabilities: readonly string[];
  readonly rules: string;
  readonly files: readonly ManifestFile[];
}

// One row of a row file, as the envelope (schemas/row.schema.json) has it.
export interface Row {
  readonly id: string;
  readonly name: string;
  readonly rules: readonly string[];
  readonly label?: string;
  readonly requires?: readonly string[];
  readonly given: unknown;
  readonly answer: unknown;
}

const HERE = new URL("./", import.meta.url);

const text = (path: string): string =>
  readFileSync(new URL(path, HERE), "utf8");

export function readManifest(): Manifest {
  return JSON.parse(text("manifest.json")) as Manifest;
}

// The values of a data file: each line of a JSON Lines file, or the one
// value of a JSON file.
export function valuesOf(path: string): unknown[] {
  const held = text(path);
  if (!path.endsWith(".jsonl")) return [JSON.parse(held) as unknown];
  return held
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as unknown);
}

// A validator whose `$ref`s resolve against the conformance directory.
export function corpusValidator(): Validator {
  return new Validator(
    (path) => JSON.parse(text(path)) as Record<string, unknown>,
  );
}

// How each value of `file` breaks its schemas, by the value's index.
export function schemaErrors(
  validator: Validator,
  file: ManifestFile,
): { index: number; errors: SchemaError[] }[] {
  return valuesOf(file.path).flatMap((value, index) => {
    const errors = file.schemas.flatMap((schema) =>
      validator.check(schema, value),
    );
    return errors.length === 0 ? [] : [{ index, errors }];
  });
}
