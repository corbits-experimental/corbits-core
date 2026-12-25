import type { Director } from "@corbits-experimental/core-protocol";
import { isRecord } from "../definition/json.ts";
import type { NamedChild } from "./address.ts";
import { defineWorkflow } from "./define.ts";
import { refusal, within } from "./refusal.ts";
import {
  checkModules,
  named,
  toolsOf,
  type WorkflowRegistry,
} from "./registry.ts";
import type { WorkflowSpec } from "./definition.ts";
import type { Selector } from "./selectors.ts";
import { checkForm, checkRefs, checkSelector } from "./stored-form.ts";
import { FIELDS, kindOf, PLACEMENT, type WorkflowStep } from "./steps.ts";

const PLACED = new Set<string>([...PLACEMENT, "timeoutMs"]);

// Steps by name, a workflow's or a race's racers, each refused as `what`
// it is.
function stepsOf(
  docs: object,
  what: string,
  registry: WorkflowRegistry,
): object {
  return Object.fromEntries(
    Object.entries(docs).map(([name, doc]) => {
      try {
        return [name, stepOf(doc, registry)];
      } catch (error) {
        throw within(`${what} ${name}`, error, "field");
      }
    }),
  );
}

function stepOf(doc: unknown, registry: WorkflowRegistry): WorkflowStep {
  if (!isRecord(doc)) throw refusal("is not an object", "field");
  const kind = kindOf(doc);
  checkForm(kind, doc, PLACED);
  const fields: Readonly<Record<string, string>> = FIELDS[kind];
  const step = Object.entries(doc).map(([field, value]) => [
    field,
    fieldOf(fields[field], value, registry),
  ]);
  return Object.fromEntries(step) as unknown as WorkflowStep;
}

// A field's value as `defineWorkflow` takes it: `what` says what it names,
// and a field that names nothing is taken as it is.
function fieldOf(
  what: string | undefined,
  value: unknown,
  registry: WorkflowRegistry,
): unknown {
  if (!what) return value;
  if (what === "step") return stepOf(value, registry);
  if (what === "director" && isRecord(value)) return chosenChild(value);
  if (what !== "racers") return named(what, value, registry);
  if (!isRecord(value)) {
    throw refusal("a race's racers are an object", "field");
  }
  return stepsOf(value, "racer", registry);
}

// A child whose ref a selector reads as the step starts: written in the
// document, since no registry entry names it. A literal ref is a name the
// registry holds.
function chosenChild(value: Record<string, unknown>): NamedChild {
  const { ref, refs, ...rest } = value;
  const extra = Object.keys(rest);
  if (!isRecord(ref) || extra.length > 0) {
    throw refusal(
      "names a director by its ref, held in the registry, or as { ref: <selector>, refs? } for a ref read as the step starts",
      "field",
    );
  }
  checkSelector("ref", ref);
  if (refs !== undefined) checkRefs(refs);
  return {
    ref: ref as Selector,
    ...(refs === undefined ? {} : { refs: refs as string[] }),
  };
}

function specOf(document: Record<string, unknown>, registry: WorkflowRegistry) {
  const { id, steps, tools, output, ...rest } = document;
  const extra = Object.keys(rest);
  if (extra.length > 0) {
    throw refusal(`takes no field ${extra.join(", ")}`, "field");
  }
  if (typeof id !== "string") {
    throw refusal(`its id is a name, got ${JSON.stringify(id)}`, "id");
  }
  if (output !== undefined) checkSelector("its output", output);
  checkModules(registry);
  return {
    id,
    output,
    steps: stepsOf(steps as object, "step", registry),
    ...(tools === undefined ? {} : { tools: toolsOf(tools, registry) }),
  };
}

// A workflow stored as JSON: what `defineWorkflow` takes, with directors,
// tools, functions and modules' ops and inputs by name. It loads to the
// same director, and hash, as the same workflow written in code; a document
// that names what the registry does not hold, or is not a workflow, is refused
// before any run. `takesOver`: the hashes of the versions whose runs under way
// it goes on with unasked, which are no part of the document or its hash.
export function loadWorkflow(
  document: unknown,
  registry: WorkflowRegistry = {},
  options: Pick<WorkflowSpec, "takesOver"> = {},
): Director {
  if (!isRecord(document) || !isRecord(document["steps"])) {
    throw refusal(
      "loadWorkflow: a workflow document is an object with steps",
      "not-a-workflow",
    );
  }
  let spec;
  try {
    spec = specOf(document, registry);
  } catch (error) {
    throw within(`workflow ${String(document["id"])}`, error, "field");
  }
  return defineWorkflow({ ...(spec as WorkflowSpec), ...options });
}
