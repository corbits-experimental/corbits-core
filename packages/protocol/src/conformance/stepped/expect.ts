import { match } from "../match.ts";
import type { Scope } from "./bind.ts";
import { isObject } from "./bytes.ts";
import { canonicalBytes } from "./bind.ts";
import { isBytes } from "./bytes.ts";
import type { Json } from "./row.ts";
import { allowsDef } from "./types.ts";

// A conversation's expectations are judged by the corpus's one matching
// rule (../match.ts), under `subset` (`$exact` where a row needs every
// key). What is particular to a conversation is done first, here: each
// input operator (a value the row already holds, a template, bytes in any
// encoding) is worked out to `{"$literal": value}`, so it is compared
// exactly, and a `$` name not yet bound is left for the matcher to bind,
// then kept for later steps.

// The request operators, which an expectation may use too.
const INPUTS: ReadonlySet<string> = new Set([
  "$literal",
  "$maybe",
  "$with",
  "$jcsSize",
  "$blobName",
  "$byteLength",
  "$slice",
  "$repeat",
  "$join",
  "$at",
  "$seal",
  "$open",
  "$sha256",
  "$asText",
]);

export interface Matching {
  readonly scope: Scope;
  // Why `actual` fails `expected`, or undefined when it matches.
  match(
    actual: Json | undefined,
    expected: Json,
    at: string,
  ): Promise<string | undefined>;
}

function onlyKey(value: Json): [string, Json] | undefined {
  if (!isObject(value)) return undefined;
  const keys = Object.keys(value);
  const [key] = keys;
  return keys.length === 1 && key?.startsWith("$")
    ? [key, value[key] as Json]
    : undefined;
}

async function prepared(scope: Scope, expected: Json): Promise<Json> {
  const op = onlyKey(expected);
  if (op?.[0] === "$") {
    return scope.lookup(String(op[1])).then(
      (value): Json => ({ $literal: value }),
      () => expected,
    );
  }
  // `$text`'s parts are strings the row may hold by name.
  if (op?.[0] === "$text" && Array.isArray(op[1])) {
    return { $text: await Promise.all(op[1].map((p) => scope.resolve(p))) };
  }
  if (op !== undefined && INPUTS.has(op[0])) {
    return { $literal: canonicalBytes(await scope.resolve(expected)) };
  }
  if (op !== undefined) return { [op[0]]: await prepared(scope, op[1]) };
  if (isBytes(expected)) return { $literal: canonicalBytes(expected) };
  if (Array.isArray(expected)) {
    return Promise.all(expected.map((item) => prepared(scope, item)));
  }
  if (!isObject(expected)) return expected;
  const entries = await Promise.all(
    Object.entries(expected).map(
      async ([key, item]): Promise<[string, Json]> => [
        key,
        await prepared(scope, item),
      ],
    ),
  );
  return Object.fromEntries(entries);
}

export function matcher(scope: Scope): Matching {
  return {
    scope,
    match: async (actual, expected, at) => {
      const bindings = new Map<string, unknown>();
      const want = await prepared(scope, expected);
      const found = match(want, actual, {
        matching: "subset",
        bindings,
        typeOf: allowsDef,
      });
      if (found !== undefined) {
        const where = `${at}${found.at}` || "answer";
        return `${where} ${found.why}: expected ${JSON.stringify(found.expected)}, got ${JSON.stringify(found.actual) ?? "nothing"}`;
      }
      for (const [name, value] of bindings) scope.save(name, value as Json);
      return found;
    },
  };
}
