// scripts/spec.ts on the repository, and on small workspaces made here that
// each break one rule of its gate or exercise one command.

import { afterAll, expect, test } from "bun:test";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  cited,
  confirmed,
  GUIDE,
  ID,
  made,
  MANIFEST,
  PAGE,
  record,
  refusing,
  REGISTRY,
  repo,
  row,
  ROWS,
  run,
  checked,
  guide,
  guided,
  titled,
  TAG,
  TESTS,
  workspace,
} from "./spec-workspace.ts";

afterAll(() => {
  for (const root of made) rmSync(root, { recursive: true, force: true });
});

test("the repository's pages and lock are fresh and pass the gate", () => {
  expect(run(repo, "check")).toMatchObject({ ok: true, said: "" });
});

test("a confirmed rule a row cites passes, and its role page prints its line", () => {
  const root = confirmed([record()]);
  const page = readFileSync(join(root, PAGE), "utf8");
  expect(page).toContain('<a id="demo.answers"></a>');
  expect(page).toContain(`**${ID}** · MUST · rows — A demo answers.`);
  expect(page).toContain("Generated from the rule records. Do not edit.");
  expect(page).not.toContain("a demo answers");
});

test("1: a citation of an unknown or a retired id fails", () => {
  const unknown = { [ROWS]: row({ rules: [ID, "demo.nothing"] }) };
  expect(run(workspace([record()], unknown), "check").said).toContain(
    `${ROWS}#a-demo: cites unknown rule demo.nothing`,
  );
  const root = workspace([record({ id: "demo.kept" })]);
  mkdirSync(join(root, "spec"), { recursive: true });
  appendFileSync(join(root, "spec/retired.txt"), `${ID}\n`);
  expect(run(root, "check").said).toContain(
    `${ROWS}#a-demo: cites retired rule ${ID}`,
  );
});

test("1: a sentence citing an unknown rule fails", () => {
  const says = "A demo answers as r[demo.nothing] says.";
  expect(run(workspace([record({ says })]), "check").said).toContain(
    `${REGISTRY}: r[${ID}]: r[demo.nothing] cites unknown rule demo.nothing`,
  );
});

test("2: a must rule with no check, type or unchecked fails; a may or an unchecked passes", () => {
  expect(run(workspace([record()], {}), "check").said).toContain(
    `${REGISTRY}: r[${ID}] has no check, no type and no unchecked`,
  );
  expect(confirmed([record({ level: "may" })], {})).toBeTruthy();
  const owed = record({ unchecked: "no finite check sees an absence" });
  expect(confirmed([owed], {})).toBeTruthy();
});

// The gate's switch for the rows' migration, read as the script holds it.
const migrated = readFileSync(
  join(repo, "scripts", "spec-gate.ts"),
  "utf8",
).includes("ROWS_MIGRATED = true");

test("3: a data row citing no rule is counted, and fails once the rows are migrated", () => {
  const files = { [ROWS]: `${cited[ROWS]}${row({ id: "loose", name: "x" })}` };
  const root = workspace([record()], files);
  run(root, "confirm", "*");
  run(root, "build");
  const { ok, said } = run(root, "check");
  expect(ok).toBe(!migrated);
  if (migrated) expect(said).toContain(`${ROWS}: 1 row(s) cite no rule`);
});

test("4: a row citing a refusing case and not refusing with its code fails; a stepped row refuses with it at a step", () => {
  const cases = [{ key: "late", when: "a late demo", answer: "`too-late`" }];
  const said = (steps?: object[]): string =>
    run(workspace([record({ cases })], refusing(steps)), "check").said;
  const fails = `${ROWS}#a-demo: cites ${ID}#late, which refuses too-late, and does not`;
  expect(said()).toContain(fails);
  expect(said([{ call: "x", refused: { code: "other" } }])).toContain(fails);
  expect(said([{ call: "x", refused: ["too-late"] }])).not.toContain(fails);
});

test("5: a changed statement fails until confirmed, and so does a new citation", () => {
  const root = confirmed([record()]);
  writeFileSync(
    join(root, REGISTRY),
    `${JSON.stringify(record({ says: "A demo answers twice." }))}\n`,
  );
  expect(run(root, "check").said).toContain(
    `spec/lock.json: r[${ID}] changed its statement since its 1 check(s) were confirmed`,
  );
  run(root, "confirm", "demo.");
  run(root, "build");
  expect(run(root, "check").ok).toBe(true);
  appendFileSync(join(root, ROWS), row({ id: "another", rules: [ID] }));
  expect(run(root, "check").said).toContain(
    `spec/lock.json: r[${ID}] is cited by ${ROWS}#another, not confirmed`,
  );
});

test("5: moving a cited test changes neither the lock nor a page", () => {
  const root = confirmed([record()], { [TESTS]: titled("") });
  writeFileSync(join(root, TESTS), titled("// moved\n\n"));
  expect(run(root, "check")).toMatchObject({ ok: true, said: "" });
});

test("7: a page edited by hand, or one no rule prints on, fails the check", () => {
  const root = confirmed([record()]);
  appendFileSync(join(root, PAGE), "\nA demo answers twice.\n");
  expect(run(root, "check").said).toContain(
    `${PAGE}: differs from what it is built from`,
  );
  run(root, "build");
  writeFileSync(join(root, ".ai/docs/spec/roles/gone.md"), "# Gone\n");
  expect(run(root, "check").said).toContain(
    ".ai/docs/spec/roles/gone.md: no rule prints here",
  );
  run(root, "build");
  expect(existsSync(join(root, ".ai/docs/spec/roles/gone.md"))).toBe(false);
});

test("a commented-out, skipped or todo test, or a string that looks like a title, backs nothing", () => {
  const sources = [
    `// test("a demo answers ${TAG}", () => {});`,
    `test.skip("a demo answers ${TAG}", () => {});`,
    `describe.skip("demos", () => { test("a demo answers ${TAG}", () => {}); });`,
    `test.todo("a demo answers ${TAG}");`,
    `expect(said).toContain("a demo answers ${TAG}");`,
  ];
  for (const source of sources) {
    expect(
      run(workspace([record()], { [TESTS]: `${source}\n` }), "check").said,
    ).toContain(`r[${ID}] has no check, no type and no unchecked`);
  }
  const live = {
    [TESTS]: `test.each([["one ${TAG}"]])("a demo answers %s", () => {});\n`,
  };
  expect(confirmed([record()], live)).toBeTruthy();
});

test("a record that states nothing, has an unknown field or a duplicate id fails", () => {
  expect(checked([record({ says: undefined })])).toContain(
    `${REGISTRY}:1: r[${ID}] states nothing: no says, type or cases`,
  );
  expect(checked([record({ kind: "answer" })])).toContain(
    `${REGISTRY}:1: unknown "kind"`,
  );
  expect(checked([record({ role: "store" })])).toContain(
    `${REGISTRY}:1: "role" is malformed`,
  );
  expect(checked([record(), record()])).toContain(`duplicate id r[${ID}]`);
});

test("prose over its cap, naming a section, or binding in a why fails", () => {
  const long = Array.from({ length: 41 }, () => "word").join(" ");
  expect(checked([record({ says: long })])).toContain(
    `r[${ID}]: says has 41 words, over 40`,
  );
  expect(checked([record({ says: "A demo answers (§3.1)." })])).toContain(
    `r[${ID}]: says names a section or a document; name a rule`,
  );
  expect(checked([record({ why: "it must." })])).toContain(
    `r[${ID}]: why uses an RFC 2119 keyword`,
  );
});

// A procedure placing the demo rule, and an ordered rule it splices in.
const ORDER = ["demo", "order"].join(".");
const ordered = record({
  id: ORDER,
  says: "The first case that applies answers.",
  cases: [
    { key: "first", when: "a first demo", answer: "`one`" },
    { key: "second", when: "any other", answer: "`two`" },
  ],
  ordered: true,
  unchecked: "a demo",
});
const procedure = (fields: object = {}): object =>
  record({
    id: ["demo", "run"].join("."),
    says: "A demo runs.",
    steps: [
      { key: "answer", rules: [ID] },
      { key: "choose", does: "Choose.", exits: [{ use: ORDER }] },
    ],
    unchecked: "a procedure of checked rules",
    ...fields,
  });

test("a procedure prints numbered steps, its rules under them and spliced exits", () => {
  const root = confirmed([record(), ordered, procedure()]);
  const page = readFileSync(join(root, PAGE), "utf8");
  expect(page).toContain("## Procedures");
  expect(page).toContain("1. A demo answers.");
  expect(page).toContain("   **demo.answers** · MUST · rows — A demo answers.");
  expect(page).toContain("2. Choose.");
  expect(page).toMatch(/\| # +\| key +\| when +\| answer +\|/u);
  expect(page).toMatch(/\| a first demo \(\[demo\.order#first\]/u);
});

test("a step naming no rule, a rule placed twice, or a use of unordered cases fails", () => {
  const twice = procedure({
    steps: [
      { key: "a", rules: [ID] },
      { key: "b", rules: [ID, "demo.gone"] },
      { key: "c", exits: [{ use: ID }] },
    ],
  });
  const { said } = run(workspace([record(), twice]), "check");
  expect(said).toContain("step b names no rule demo.gone");
  expect(said).toContain(`${ID} is placed by demo.run#a too`);
  expect(said).toContain(`step c uses ${ID}, not ordered`);
});

test("rename keeps the old id in was, rewrites citations and moves the lock", () => {
  const root = confirmed([record()]);
  const renamed = ["demo", "replies"].join(".");
  expect(run(root, "rename", ID, renamed).ok).toBe(true);
  expect(readFileSync(join(root, ROWS), "utf8")).toContain(`"${renamed}"`);
  expect(readFileSync(join(root, REGISTRY), "utf8")).toContain(
    `"was":["${ID}"]`,
  );
  run(root, "build");
  expect(run(root, "check")).toMatchObject({ ok: true, said: "" });
  appendFileSync(join(root, ROWS), row({ id: "late", rules: [ID] }));
  expect(run(root, "show", ID).out).toContain(`${renamed} · node · MUST`);
});

test("the guide links rules where they print, under its cap and binding nothing", () => {
  expect(guided("See [it](spec/roles/node.md#demo.gone).\n")).toContain(
    `${GUIDE}#demo.gone: cites unknown rule demo.gone`,
  );
  expect(guided(`See [it](spec/roles/hub.md#${ID}).\n`)).toContain(
    `the link to ${ID} goes to spec/roles/hub.md, not spec/roles/node.md`,
  );
  expect(guided("A reader should check.\n")).toContain(
    `${GUIDE}: uses an RFC 2119 keyword`,
  );
  expect(guided(`${"word ".repeat(3001)}\n`)).toContain(
    `${GUIDE}: 3001 words, over 3000`,
  );
  expect(
    confirmed([record()], guide(`See [it](spec/roles/node.md#${ID}).\n`)),
  ).toBeTruthy();
});

test("the first pure row of at most 400 characters prints as the example", () => {
  const root = confirmed([record()], { ...cited, ...MANIFEST });
  const page = readFileSync(join(root, PAGE), "utf8");
  expect(page).toContain("Protocol 9.9.9.");
  expect(page).toContain(
    'Example `demo/rows.jsonl#a-demo`:\n\n```json\n{ "given": {}, "answer": {} }\n```',
  );
});

test("the CLI prints one rule, lists by prefix and cuts long output with a hint", () => {
  const many = Array.from({ length: 130 }, (_, i) =>
    record({ id: `demo.many.r${String(i)}`, unchecked: "a demo" }),
  );
  const root = confirmed([record(), ...many]);
  const shown = run(root, "show", ID).out.split("\n");
  expect(shown[0]).toBe(
    `${ID} · node · MUST · protocol · rows — A demo answers.`,
  );
  expect(shown.at(-2)).toMatch(/^spec [0-9a-f]{8} · 131 rules · 0 stale$/u);
  const listed = run(root, "ls", "demo.many").out.split("\n");
  expect(listed.length).toBeLessThanOrEqual(121);
  expect(listed.join("\n")).toContain("give a longer prefix, or add --all");
  const json = run(root, "role", "node", "--json").out.trim().split("\n");
  expect(json).toHaveLength(132);
});
