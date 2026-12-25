import type { ToolDefinition } from "@corbits-experimental/core-protocol";
import { definitionOf } from "../definition/written.ts";
import { selectorsOf, sources, withReads } from "./after.ts";
import { absent, Presence } from "./presence.ts";
import { checkRace, checkWinners } from "./racers.ts";
import { refuse, refusal, within } from "./refusal.ts";
import {
  paths,
  required,
  splitPath,
  stepField,
  type Selector,
} from "./selectors.ts";
import { checkShapes } from "./shapes.ts";
import {
  checkFields,
  checkMap,
  checkStepId,
  checkWorkflowId,
} from "./step-checks.ts";
import {
  kindOf,
  routeOf,
  type Shape,
  type Steps,
  type WorkflowStep,
} from "./steps.ts";

export interface WorkflowSpec {
  readonly id: string;
  // Several ready at once start in the code-unit order of their ids.
  readonly steps: Steps;
  // The tools the tool steps call. When given, every one must name one.
  readonly tools?: readonly ToolDefinition[];
  // The shape a run's input must fit; one that does not fails the run with
  // code `invalid-input` before any step starts.
  readonly accepts?: Shape;
  // What the run completes with. Default: every completed step's output by
  // step id.
  readonly output?: Selector;
  // The hashes of the versions whose runs under way it goes on with, without
  // asking a person, though they did a step that is gone here or are in one of
  // another kind: you have seen that their steps go on into these. No part of
  // the hash.
  readonly takesOver?: readonly string[];
}

// A checked spec: every step after what it reads, default inputs filled in.
export type Flow = WorkflowSpec;

// The upstream default-input convention: a step after no other reads the
// run's input, a step after one reads that step's output, and anything else
// must say where its input comes from.
function withDefaultInput(id: string, primitive: WorkflowStep): WorkflowStep {
  if ("send" in primitive || "receive" in primitive) return primitive;
  if (primitive.input !== undefined) return primitive;
  const after = primitive.after ?? [];
  if (after.length > 1) {
    throw refusal(
      `step ${id}: comes after ${after.join(", ")} and has no input; give it an input saying what it reads`,
      "input",
    );
  }
  const from = after[0] === undefined ? "input" : `steps.${after[0]}.output`;
  return { ...primitive, input: { from } };
}

// The workflow's output is checked as a step is, and named as itself.
const OUTPUT = "its output";

function checkNames(id: string, primitive: WorkflowStep, steps: Steps): void {
  const where = `step ${id}`;
  kindOf(primitive, where);
  const { onFailure, compensate } = primitive;
  refuse(
    where,
    onFailure === undefined || compensate === undefined,
    "takes onFailure or compensate, not both: with onFailure the named step stands in and the run goes on; with compensate it runs and the run still fails",
    "handlers",
  );
  for (const [field, other] of [
    ...(primitive.after ?? []).map((dep) => ["after", dep] as const),
    ...(onFailure === undefined ? [] : [["onFailure", onFailure] as const]),
    ...(compensate === undefined ? [] : [["compensate", compensate] as const]),
  ]) {
    refuse(where, other !== id, `${field} names the step itself`, "names");
    refuse(
      where,
      Object.hasOwn(steps, other),
      `${field} names ${other}, which is not a step`,
      "names",
    );
  }
}

// A path reads the run's input or a step's input, output or error; `own`: the
// step that reads it, which it may not read.
function checkPath(
  where: string,
  path: string,
  steps: Steps,
  own?: string,
): void {
  const [root, key, field] = splitPath(path) ?? [];
  if (root === "input") return;
  const named = root === "steps" && typeof key === "string";
  refuse(
    where,
    named && (field === "input" || field === "output" || field === "error"),
    `path ${path} reads nothing; a path is input or steps.<id>.input, .output or .error, then keys with dots and indices as [0]`,
    "path",
  );
  const other = String(key);
  refuse(
    where,
    Object.hasOwn(steps, other),
    `path ${path} names ${other}, which is not a step`,
    "path",
  );
  refuse(where, other !== own, `path ${path} reads the step itself`, "path");
}

// A step's error is read once it failed and routed: a step with neither
// `onFailure` nor `compensate` that fails fails the run, so nothing reads
// its error.
function checkError(id: string, selector: Selector, steps: Steps): void {
  for (const path of required(selector)) {
    const [other = "", field] = stepField(path) ?? [];
    if (field !== "error") continue;
    refuse(
      `step ${id}`,
      routeOf(steps[other]) !== undefined,
      `path ${path} reads the error of ${other}, which has neither onFailure nor compensate; its failure fails the run, so nothing reads it`,
      "error-read",
    );
  }
}

// What the workflow's output reads is sure to have a value once a run
// completes: what it reads outside `firstOf`, and one operand of each
// `firstOf`.
function checkOutput(selector: Selector, presence: Presence): void {
  const plain = new Set(required(selector));
  for (const [how, done] of presence.outputWays()) {
    const gone = absent(selector, done);
    const path = gone.find((read) => plain.has(read));
    const why =
      path === undefined
        ? `firstOf (none of ${gone.join(", ")}) has no value; give it an operand that has one`
        : `${path} has no value; read it inside firstOf, with what to read instead`;
    refuse(OUTPUT, gone.length === 0, `when ${how}, ${why}`, "output-absent");
  }
}

// A step waits on those it runs after and on those that route to it.
function checkAcyclic(steps: Steps): void {
  const done = new Set<string>();
  const visiting: string[] = [];
  const visit = (id: string): void => {
    if (done.has(id)) return;
    if (visiting.includes(id)) {
      const cycle = [...visiting.slice(visiting.indexOf(id)), id];
      throw refusal(
        `steps ${cycle.join(" -> ")} wait on each other in a cycle`,
        "cycle",
      );
    }
    visiting.push(id);
    const after = steps[id]?.after ?? [];
    for (const dep of [...after, ...sources(steps, id)]) visit(dep);
    visiting.pop();
    done.add(id);
  };
  for (const id of Object.keys(steps)) visit(id);
}

// Names and paths first, so every step a step reads is one; then each step
// comes after what it reads.
function placed(spec: WorkflowSpec): Steps {
  for (const [id, primitive] of Object.entries(spec.steps)) {
    checkStepId(id);
    checkNames(id, primitive, spec.steps);
    for (const selector of selectorsOf(primitive)) {
      for (const path of paths(selector)) {
        checkPath(`step ${id}`, path, spec.steps, id);
      }
    }
  }
  for (const path of spec.output ? paths(spec.output) : []) {
    checkPath(OUTPUT, path, spec.steps);
  }
  return withReads(spec.steps);
}

function checked(spec: WorkflowSpec): Flow {
  if (Object.keys(spec.steps).length === 0) {
    throw refusal("has no steps", "not-a-workflow");
  }
  const read = placed(spec);
  checkAcyclic(read);
  // Entries, not assigned, so a step named `__proto__` is one.
  const steps: Steps = Object.fromEntries(
    Object.entries(read).map(([id, step]) => [id, withDefaultInput(id, step)]),
  );
  for (const [id, primitive] of Object.entries(read)) {
    const where = `step ${id}`;
    for (const selector of selectorsOf(steps[id]!)) {
      checkError(id, selector, read);
      checkWinners(where, selector, read);
      const why = checkShapes(selector, spec);
      refuse(where, why === undefined, String(why), "shape");
    }
    checkFields(where, primitive, spec.tools);
    if ("map" in primitive) checkMap(id, primitive, spec.steps, spec.tools);
    if ("race" in primitive) checkRace(id, primitive, read, spec.tools);
  }
  const presence = new Presence(steps);
  const [dead, reason] = presence.cannotRun() ?? [];
  if (dead !== undefined) {
    throw refusal(
      `step ${dead}: can never run: ${String(reason)}`,
      "never-runs",
    );
  }
  if (spec.output) {
    checkWinners(OUTPUT, spec.output, read);
    checkOutput(spec.output, presence);
    const why = checkShapes(spec.output, spec);
    refuse(OUTPUT, why === undefined, String(why), "shape");
  }
  return {
    id: spec.id,
    steps,
    ...(spec.accepts ? { accepts: spec.accepts } : {}),
    ...(spec.output ? { output: spec.output } : {}),
    ...(spec.tools
      ? { tools: spec.tools.map((tool) => definitionOf(tool)) }
      : {}),
  };
}

// Every refusal names the workflow, then the step (or its output) and what
// to change.
export function checkFlow(spec: WorkflowSpec): Flow {
  checkWorkflowId(spec.id);
  try {
    return checked(spec);
  } catch (error) {
    throw within(`workflow ${spec.id}`, error, "not-a-workflow");
  }
}
