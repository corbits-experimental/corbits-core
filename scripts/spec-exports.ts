// The declaration of a name `@corbits-experimental/core-protocol` exports, as its source
// says it: a rule whose statement is a type names the export, and the
// document shows the declaration. A name is followed from the package's
// entry points through re-exports and imports to the statement that
// declares it.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { parseSync } from "@swc/core";

const PACKAGE = "packages/protocol";

export type Declarations = (name: string) => string | undefined;

type Node = Record<string, unknown> & {
  type?: string;
  span?: { start: number; end: number };
};
interface Source {
  bytes: Buffer;
  body: Node[];
}

const list = (value: unknown): Node[] =>
  Array.isArray(value) ? (value as Node[]) : [];
const nameOf = (node: unknown): string =>
  String((node as Node | undefined)?.value ?? "");
const bare = (decl: Node): boolean =>
  decl.type === "FunctionDeclaration" && !decl.body;

// What callers see: a function without its body, a class without its
// methods' bodies or private members, a typed constant without its value. Spans count bytes
// from 1.
function cutsOf(bytes: Buffer, decl: Node, end: number): [number, number][] {
  const span = (node: unknown) => (node as Node | undefined)?.span;
  const body = span(decl.body);
  if (decl.type === "FunctionDeclaration" && body) {
    return [[body.start - 1, end]];
  }
  if (decl.type === "ClassDeclaration") {
    // A private member is no caller's.
    return list(decl.body).flatMap((member): [number, number][] => {
      const own = member.span;
      const key = (member.key as Node | undefined)?.type;
      if (
        own &&
        (member.accessibility === "private" || key === "PrivateName")
      ) {
        return [[own.start - 1, own.end - 1]];
      }
      const fn = span(
        (member.function as Node | undefined)?.body ?? member.body,
      );
      return fn ? [[fn.start - 1, fn.end - 1]] : [];
    });
  }
  const [one] =
    decl.type === "VariableDeclaration" ? list(decl.declarations) : [];
  const init = span(one?.init);
  if (!(one?.id as Node | undefined)?.typeAnnotation || !init) return [];
  let k = init.start - 2;
  while (k > 0 && bytes[k] !== 0x3d) k--;
  return [[k, end]];
}

// A statement as shown, with the comment directly over it.
function shown({ bytes }: Source, statement: Node, decl: Node): string {
  const { start, end } = statement.span ?? { start: 1, end: 1 };
  let text = "";
  let from = start - 1;
  for (const [cut, to] of cutsOf(bytes, decl, end - 1)) {
    text += `${bytes.subarray(from, cut).toString("utf8").trimEnd()};`;
    from = to;
  }
  text += bytes.subarray(from, end - 1).toString("utf8");
  const before = bytes
    .subarray(0, start - 1)
    .toString("utf8")
    .split("\n");
  before.pop();
  const comment: string[] = [];
  while (/^\s*(?:\/\/|\/\*|\*)/u.test(before.at(-1) ?? "")) {
    comment.unshift(before.pop() ?? "");
  }
  return [
    ...comment,
    text.replaceAll(/\{\s*;/gu, "{").replace(/;;$/u, ";"),
  ].join("\n");
}

const declaredName = (decl: Node): string =>
  nameOf(
    decl.type === "VariableDeclaration"
      ? list(decl.declarations)[0]?.id
      : (decl.identifier ?? decl.id),
  );

// The statements of a file that declare `name`; an overloaded function's
// implementation, which no caller sees, left out.
function ownOf(source: Source, name: string, local: boolean): string[] {
  const found = source.body.flatMap((statement) => {
    const exported = statement.type === "ExportDeclaration";
    const decl = (exported ? statement.declaration : statement) as Node;
    const held = (exported || local) && declaredName(decl) === name;
    return held ? [{ statement, decl }] : [];
  });
  const overloaded = found.some(({ decl }) => bare(decl));
  return found
    .filter(
      ({ decl }) =>
        !overloaded || decl.type !== "FunctionDeclaration" || bare(decl),
    )
    .map(({ statement, decl }) => shown(source, statement, decl));
}

type Read = (file: string) => Source;

// `name` as `file` exports it, or as it holds it when `local`: its own
// statement, or where an export or an import of it leads.
function find(
  read: Read,
  file: string,
  name: string,
  seen: Set<string>,
  local = false,
): string | undefined {
  if (seen.has(`${file}#${name}#${local}`)) return undefined;
  seen.add(`${file}#${name}#${local}`);
  const source = read(file);
  const own = ownOf(source, name, local);
  if (own.length > 0) return own.join("\n\n");
  for (const statement of source.body) {
    const from = nameOf(statement.source);
    const there = from ? normalize(join(dirname(file), from)) : undefined;
    const leads: [string, string, boolean][] = [];
    if (statement.type === "ExportAllDeclaration" && there && !local)
      leads.push([there, name, false]);
    for (const spec of list(statement.specifiers)) {
      const orig = nameOf(spec.orig);
      if (
        statement.type === "ImportDeclaration" &&
        local &&
        there &&
        nameOf(spec.local) === name
      ) {
        leads.push([there, nameOf(spec.imported ?? spec.local), false]);
      }
      const exported = spec.exported ? nameOf(spec.exported) : orig;
      if (
        statement.type === "ExportNamedDeclaration" &&
        !local &&
        exported === name
      ) {
        leads.push([there ?? file, orig, there === undefined]);
      }
    }
    for (const [next, called, inner] of leads) {
      const found = find(read, next, called, seen, inner);
      if (found) return found;
    }
  }
  return undefined;
}

export function declarationsOf(root: string): Declarations {
  const sources = new Map<string, Source>();
  const read: Read = (file) => {
    const path = join(root, file);
    if (!sources.has(file)) {
      const bytes = existsSync(path) ? readFileSync(path) : Buffer.from("");
      const { body } = parseSync(bytes.toString("utf8"), {
        syntax: "typescript",
      });
      sources.set(file, { bytes, body: body as unknown as Node[] });
    }
    return sources.get(file) as Source;
  };
  const manifest = join(root, PACKAGE, "package.json");
  const { exports = {} } = (
    existsSync(manifest) ? JSON.parse(readFileSync(manifest, "utf8")) : {}
  ) as { exports?: Record<string, string> };
  const entries = Object.values(exports).map((path) =>
    normalize(join(PACKAGE, path)),
  );
  return (name) => {
    const seen = new Set<string>();
    return entries.map((entry) => find(read, entry, name, seen)).find(Boolean);
  };
}
