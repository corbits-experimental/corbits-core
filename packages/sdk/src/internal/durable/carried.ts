import {
  moduleCommandProblem,
  moduleOp,
  type Director,
  type Failure,
  type RunState,
} from "@corbits-experimental/core-protocol";
import { undoOf, type Asked, type Undo } from "./format.ts";

// What a step asks of the code around the function: a module its director
// declares, or a director it may start.

export type Parts = Pick<Director, "directors" | "tools" | "modules">;

export type Lack = Failure & {
  readonly code: "not-carried" | "invalid-arguments";
};

const notCarried = (what: string): Lack => ({
  code: "not-carried",
  message: `the director of this run carries no ${what}`,
});

// Why the code cannot make a step, by the step or its undo, or undefined.
// What is not there at all is said before arguments that do not fit.
export function lackOf(
  state: RunState,
  parts: Parts,
  asked: Asked,
): Lack | undefined {
  const undo = undoOf(asked);
  const own = lackOfOne(state, parts, asked);
  const undos = undo && lackOfOne(state, parts, undo);
  return own?.code === "invalid-arguments" && undos ? undos : (own ?? undos);
}

function lackOfOne(
  state: RunState,
  parts: Parts,
  asked: Undo,
): Lack | undefined {
  if ("child" in asked) {
    const { director } = asked.child;
    const { directors } = parts;
    // Code that holds no list may still name a director the node knows.
    if (!directors || directors.some(({ ref }) => ref === director)) {
      return undefined;
    }
    return notCarried(`director "${director}"`);
  }
  if ("input" in asked) {
    const [name = ""] = asked.input.kind.slice("input.".length).split(":");
    return isDeclared(state, parts, name)
      ? undefined
      : notCarried(`module "${name}"`);
  }
  return "op" in asked ? lackOfOp(state, parts, asked) : undefined;
}

// Whether the run declares a module, at the version the code has.
function isDeclared(state: RunState, parts: Parts, name: string): boolean {
  const declared = state.status.modules?.find((m) => m.name === name);
  const carried = parts.modules?.find((m) => m.name === name);
  return declared !== undefined && declared.version === carried?.version;
}

function lackOfOp(
  state: RunState,
  parts: Parts,
  asked: Extract<Undo, { op: object }>,
): Lack | undefined {
  const { module, op, with: data } = asked.op;
  const kind = `intent.${module}:${op}` as const;
  const director = { ref: "", hash: "", ...parts, decide: () => [] };
  if (!isDeclared(state, parts, module))
    return notCarried(`module "${module}"`);
  if (!moduleOp(director, kind)) return notCarried(`op "${module}:${op}"`);
  // The output of its step is one of the arguments, and is not known before
  // the undo is sent.
  if (asked.outputAs !== undefined) return undefined;
  const message = moduleCommandProblem(director, {
    type: "module",
    kind,
    data,
  });
  return message === undefined
    ? undefined
    : { code: "invalid-arguments", message };
}
