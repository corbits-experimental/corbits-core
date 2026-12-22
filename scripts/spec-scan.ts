// The checks that cite a rule, found where they are kept: rows and scenarios
// (language-neutral data), the port suites' cases and bun tests' titles
// (TypeScript, parsed, so a comment or a skipped test cites nothing), and the
// guide's links, so a changed rule makes its paragraph stale. None is run.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseSync } from "@swc/core";

export interface Check {
  kind: "row" | "scenario" | "suite" | "test" | "guide";
  file: string;
  // What it is called, without its tags: what the documents print.
  name: string;
  // Stable across edits that move it: the lock keys citations by it.
  identity: string;
  // The citations in a `rules` list or a test's tags, and those in a row's
  // singular `rule`, which the target form replaces.
  cites: string[];
  older: string[];
  answer?: unknown;
  // A data row or scenario as written.
  value?: Record<string, unknown>;
}

// The registry is kept beside the rows and is none of them.
const SKIPPED =
  /(?:^|\/)(?:node_modules|rfc|tmp|\.claude|conformance\/rules)\//u;
// A tag is a rule id, a case of one as `id#key`, or an older form.
const TAGS =
  /(?:\s*\[[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:#[a-z0-9-]+)?(?:@http|@client)?\])+\s*$/u;
const TESTS = new Set(["test", "it", "describe", "conformance"]);
const SKIPS = new Set(["skip", "todo"]);

type Node = Record<string, unknown> & { type?: string };

const scan = (root: string, pattern: string): string[] =>
  [...new Bun.Glob(pattern).scanSync({ cwd: root, onlyFiles: true })]
    .filter((path) => !SKIPPED.test(path))
    .toSorted();
const json = (root: string, file: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(root, file), "utf8")) as Record<string, unknown>;
// A scenario's `rule` is the sentence it shows: only an id is a citation.
const ids = (values: unknown[]): string[] =>
  values.filter(
    (id): id is string => typeof id === "string" && !/\s/u.test(id),
  );

function made(
  kind: Check["kind"],
  file: string,
  name: string,
  key: string,
  held: Record<string, unknown>,
): Check {
  const { rule, rules, answer } = held;
  const cites = ids(Array.isArray(rules) ? rules : []);
  return {
    kind,
    file,
    name,
    identity: `${file}#${key}`,
    cites,
    older: ids([rule]),
    answer,
    ...(kind === "row" || kind === "scenario" ? { value: held } : {}),
  };
}

function rowChecks(root: string, file: string): Check[] {
  const lines = readFileSync(join(root, file), "utf8").split("\n");
  return lines.flatMap((line) => {
    if (line.trim() === "") return [];
    const row = JSON.parse(line) as Record<string, unknown>;
    const hash = new Bun.CryptoHasher("sha256").update(line).digest("hex");
    const key = String(row.id ?? row.name ?? hash.slice(0, 12));
    return [made("row", file, String(row.name ?? row.id ?? ""), key, row)];
  });
}

function scenarioCheck(root: string, file: string): Check {
  const held = json(root, file);
  const id = String(held.id ?? "");
  return made(
    "scenario",
    file,
    typeof held.rule === "string" ? held.rule : id,
    id,
    held,
  );
}

const nodes = (value: unknown): Node[] =>
  Array.isArray(value)
    ? value.flatMap((one) => nodes(one))
    : value && typeof value === "object"
      ? [value as Node]
      : [];
const children = (node: Node): Node[] =>
  Object.entries(node).flatMap(([key, value]) =>
    key === "span" ? [] : nodes(value),
  );
const first = (node: Node): Node | undefined =>
  nodes(node.arguments)[0]?.expression as Node | undefined;

function textOf(node: Node | undefined): string | undefined {
  if (node?.type === "StringLiteral") return String(node.value);
  if (node?.type !== "TemplateLiteral") return undefined;
  const quasis = node.quasis as { cooked?: string; raw: string }[];
  return quasis.map((one) => one.cooked ?? one.raw).join("…");
}

function parsed(root: string, file: string): Node[] {
  const source = readFileSync(join(root, file), "utf8");
  return nodes(parseSync(source, { syntax: "typescript" }).body);
}

const walk = (node: Node, visit: (one: Node) => boolean): void => {
  if (visit(node)) for (const child of children(node)) walk(child, visit);
};

// Each object literal of a suite file that has a `rules` list: one case.
function suiteChecks(root: string, file: string): Check[] {
  const found: Check[] = [];
  for (const top of parsed(root, file)) {
    walk(top, (node) => {
      const props =
        node.type === "ObjectExpression" ? nodes(node.properties) : [];
      const value = (key: string): Node | undefined =>
        props.find((p) => (p.key as Node | undefined)?.value === key)?.value as
          Node | undefined;
      const rules = value("rules");
      if (rules?.type === "ArrayExpression") {
        const name = textOf(value("name")) ?? "";
        const cites = nodes(rules.elements).flatMap(
          (one) => textOf(one.expression as Node) ?? [],
        );
        found.push(made("suite", file, name, name, { rules: cites }));
      }
      return true;
    });
  }
  return found;
}

// A call's callee: its base name, the members after it, and the table of
// an `.each(table)`.
function calleeOf(node: Node | undefined): {
  base?: string;
  members: string[];
  table?: Node | undefined;
} {
  if (node?.type === "Identifier")
    return { base: String(node.value), members: [] };
  if (node?.type === "MemberExpression") {
    const inner = calleeOf(node.object as Node);
    return {
      ...inner,
      members: [...inner.members, String((node.property as Node).value ?? "")],
    };
  }
  if (node?.type !== "CallExpression") return { members: [] };
  const inner = calleeOf(node.callee as Node);
  return inner.members.at(-1) === "each"
    ? { ...inner, table: first(node) }
    : inner;
}

const isTest = (node: Node): boolean =>
  node.type === "CallExpression" &&
  TESTS.has(calleeOf(node.callee as Node).base ?? "");
const runsTests = (node: Node): boolean =>
  children(node).some((child) => isTest(child) || runsTests(child));

// The titles of a test file's live tests: each test's or describe's own,
// and each string of a table a test runs over (`.each`, `for ... of`,
// `.forEach`), a row's title. A skipped or `todo` call is not walked.
function titlesOf(body: readonly Node[]): string[] {
  const consts = new Map<string, Node>();
  for (const node of body) {
    const decl = (
      node.type === "ExportDeclaration" ? node.declaration : node
    ) as Node;
    for (const one of nodes(decl.declarations)) {
      const id = one.id as Node | undefined;
      if (id?.type === "Identifier" && one.init)
        consts.set(String(id.value), one.init as Node);
    }
  }
  const titles: string[] = [];
  const rows = (table: Node | undefined): void => {
    const held =
      table?.type === "Identifier" ? consts.get(String(table.value)) : table;
    if (!held) return;
    walk(held, (node) => {
      const said = textOf(node);
      if (said !== undefined) titles.push(said);
      return said === undefined;
    });
  };
  const visit = (node: Node): boolean => {
    const { base, members, table } = calleeOf(node.callee as Node);
    if (isTest(node) && members.some((one) => SKIPS.has(one))) return false;
    if (isTest(node)) {
      titles.push(textOf(first(node)) ?? "");
      if (members.includes("each")) rows(table);
    } else if (
      node.type === "CallExpression" &&
      base &&
      members.at(-1) === "forEach" &&
      runsTests(node)
    ) {
      rows((node.callee as Node).object as Node);
    }
    if (node.type === "ForOfStatement" && runsTests(node.body as Node))
      rows(node.right as Node);
    return true;
  };
  for (const node of body) walk(node, visit);
  return titles;
}

function testChecks(root: string, file: string): Check[] {
  return titlesOf(parsed(root, file)).flatMap((title) => {
    const tags = TAGS.exec(title)?.[0];
    if (!tags) return [];
    const name = title.slice(0, -tags.length).trim().replaceAll("%s", "…");
    const cites = [...tags.matchAll(/\[([^\]]+)\]/gu)].map(([, id]) => id);
    return [made("test", file, name, name, { rules: cites })];
  });
}

export const GUIDE = ".ai/docs/GUIDE.md";

// Each rule the guide links to, as `[text](spec/<page>#<id>)`.
export function guideLinks(source: string): { page: string; id: string }[] {
  return [...source.matchAll(/\]\((spec\/[^)#\s]+)#([^)\s]+)\)/gu)].map(
    ([, page = "", id = ""]) => ({ page, id }),
  );
}

function guideChecks(root: string): Check[] {
  const path = join(root, GUIDE);
  if (!existsSync(path)) return [];
  const linked = guideLinks(readFileSync(path, "utf8")).map((one) => one.id);
  return [...new Set(linked)].map((id) =>
    made("guide", GUIDE, "the guide", id, { rules: [id] }),
  );
}

// The manifest's files that hold no rows (golden logs, their states, the
// operations table): they cite nothing and are checked by no gate here.
// Schemas and the manifest itself are none of the rows either.
const ROW_SCHEMAS = /(?:^|\/)(?:row|stepped-row|scenario)\.schema\.json$/u;
const unlike = (schemas: string[]): boolean =>
  schemas.length > 0 && !schemas.some((one) => ROW_SCHEMAS.test(one));
function notRows(root: string, conformance: string): Set<string> {
  const at = join(root, conformance, "manifest.json");
  if (!existsSync(at)) return new Set();
  const { files } = JSON.parse(readFileSync(at, "utf8")) as {
    files: { path: string; schemas?: string[] }[];
  };
  return new Set(
    files
      .filter((file) => unlike(file.schemas ?? []))
      .map((file) => `${conformance}/${file.path}`),
  );
}

// A file read whole shows the rules its manifest entry lists, as one row.
function fileChecks(root: string, conformance: string): Check[] {
  const at = join(conformance, "manifest.json");
  if (!existsSync(join(root, at))) return [];
  type File = { path: string; rules?: string[] };
  const { files = [] } = json(root, at) as { files?: File[] };
  return files.flatMap(({ path, rules }) =>
    rules === undefined
      ? []
      : [made("row", `${conformance}/${path}`, path, "", { rules })],
  );
}

export function collectChecks(root: string): Check[] {
  const conformance = "packages/*/src/conformance";
  const skipped = notRows(root, "packages/protocol/src/conformance");
  const data = (pattern: string): string[] =>
    scan(root, `${conformance}/${pattern}`).filter(
      (f) => !skipped.has(f) && !/\/schemas\/|\/manifest\.json$/u.test(f),
    );
  return [
    ...fileChecks(root, "packages/protocol/src/conformance"),
    ...data("**/*.jsonl").flatMap((f) => rowChecks(root, f)),
    ...data("**/*.json").map((f) => scenarioCheck(root, f)),
    ...scan(root, `${conformance}/cases/**/*.ts`).flatMap((f) =>
      suiteChecks(root, f),
    ),
    ...scan(root, "**/*.test.ts").flatMap((f) => testChecks(root, f)),
    ...guideChecks(root),
  ];
}
