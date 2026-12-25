import { definitionJson } from "../definition/hash.ts";

// The functions a stored workflow's rows name (compute, where, while,
// carry), written as data so every language runs the same ones
// (conformance/schemas/workflow-function.schema.json):
// - `const`: answers `value`, whatever it is given (nothing when absent);
// - `echo`: answers its first argument;
// - `fail`: throws `message`;
// - `table`: the first row whose `args` equal the arguments (as JSON, keys
//   in any order) answers its `returns`, or throws its `throws`; arguments
//   no row lists throw.
export type FunctionStub =
  | { readonly fn: "const"; readonly value?: unknown }
  | { readonly fn: "echo" }
  | { readonly fn: "fail"; readonly message: string }
  | { readonly fn: "table"; readonly rows: readonly TableRow[] };

export type TableRow = { readonly args: readonly unknown[] } & (
  { readonly returns?: unknown } | { readonly throws: string }
);

// What a stub answers `args`: a value, or the message it throws.
export type StubAnswer =
  { readonly returns?: unknown } | { readonly throws: string };

function tabled(rows: readonly TableRow[], args: unknown[]): StubAnswer {
  const asked = definitionJson(args);
  const row = rows.find((one) => definitionJson(one.args) === asked);
  if (row === undefined) return { throws: `no row for ${asked}` };
  const { args: _args, ...answer } = row;
  return answer;
}

export function answerOf(stub: FunctionStub, args: unknown[]): StubAnswer {
  switch (stub.fn) {
    case "const":
      return "value" in stub ? { returns: stub.value } : {};
    case "echo":
      return { returns: args[0] };
    case "fail":
      return { throws: stub.message };
    case "table":
      return tabled(stub.rows, args);
  }
}

// The stub as the function a workflow calls.
export function stubFunction(
  stub: FunctionStub,
): (...args: unknown[]) => unknown {
  return (...args) => {
    const answer = answerOf(stub, args);
    if ("throws" in answer) throw new Error(answer.throws);
    return answer.returns;
  };
}
