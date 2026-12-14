// Small workspaces for the spec gate's tests: each holds a protocol
// registry of demo records and the files given, and `run` drives
// scripts/spec.ts on one.

import { expect } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const repo = join(import.meta.dir, "..", "..", "..");
const spec = join(repo, "scripts", "spec.ts");
export const REGISTRY =
  "packages/protocol/src/conformance/rules/protocol/demo.jsonl";
export const PAGE = ".ai/docs/spec/roles/node.md";
const CONFORMANCE = "packages/protocol/src/conformance";
export const ROWS = `${CONFORMANCE}/demo/rows.jsonl`;
export const TESTS = "packages/demo/src/demo.test.ts";
export const GUIDE = ".ai/docs/GUIDE.md";
// Ids are spliced in so that this file's own strings cite no rule.
export const ID = ["demo", "answers"].join(".");
export const TAG = `[${ID}]`;
export const made: string[] = [];

export const record = (fields: object = {}): object => ({
  id: ID,
  says: "A demo answers.",
  role: "node",
  level: "must",
  binds: "protocol",
  ...fields,
});
export const row = (fields: object): string =>
  `${JSON.stringify({ id: "a-demo", name: "a demo answers", ...fields, given: {}, answer: {} })}\n`;
export const cited = { [ROWS]: row({ rules: [ID] }) };
// A row citing the demo's refusing case `late`, stepped when given steps.
export const refusing = (steps?: object[]): Record<string, string> => ({
  [ROWS]: row({ rules: [`${ID}#late`], ...(steps ? { steps } : {}) }),
});
export const MANIFEST = {
  [`${CONFORMANCE}/manifest.json`]: JSON.stringify({
    protocol: "9.9.9",
    files: [{ path: "demo/rows.jsonl", family: "pure" }],
  }),
};

// A workspace whose protocol registry holds `records`, with `files`.
export function workspace(
  records: object[],
  files: Record<string, string> = cited,
): string {
  const root = mkdtempSync(join(tmpdir(), "spec-"));
  made.push(root);
  const all = {
    [REGISTRY]: records.map((one) => `${JSON.stringify(one)}\n`).join(""),
    ...files,
  };
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

interface Ran {
  ok: boolean;
  said: string;
  out: string;
}

export function run(root: string, ...args: string[]): Ran {
  const result = Bun.spawnSync(["bun", spec, ...args, "--root", root], {
    stderr: "pipe",
    stdout: "pipe",
  });
  return {
    ok: result.exitCode === 0,
    said: result.stderr.toString(),
    out: result.stdout.toString(),
  };
}

// A workspace confirmed and built as it is: what a change then breaks is
// that change's alone.
export function confirmed(
  records: object[],
  files?: Record<string, string>,
): string {
  const root = workspace(records, files);
  expect(run(root, "confirm", "*").ok).toBe(true);
  expect(run(root, "build").ok).toBe(true);
  expect(run(root, "check")).toMatchObject({ ok: true, said: "" });
  return root;
}

// What the check says of a workspace of `records` and `files`.
export const checked = (
  records: object[],
  files?: Record<string, string>,
): string => run(workspace(records, files), "check").said;

// A test file holding one test titled with the demo rule, below `above`.
export const titled = (above: string): string =>
  `${above}test("a demo answers ${TAG}", () => {});\n`;

// The cited rows and a guide of `text`.
export const guide = (text: string): Record<string, string> => ({
  ...cited,
  [GUIDE]: text,
});

// What the check says of the demo rule with a guide of `text`.
export const guided = (text: string): string =>
  checked([record()], guide(text));
