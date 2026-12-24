// A stored workflow and the registry's modules: the version and the shapes
// are the registry's, and a document declares no shapes of its own.

import { expect, test } from "bun:test";
import {
  defineModule,
  Failure,
  GrantRef,
} from "@corbits-experimental/core-protocol";
import {
  call,
  defineWorkflow,
  literal,
  loadWorkflow,
  receive,
} from "../internal/lower.ts";

const payments = (version: number) =>
  defineModule({
    name: "payments",
    version,
    ops: { charge: { input: Failure, output: GrantRef } },
    inputs: { settled: Failure },
  });
const sent = { literal: { message: "m" } };
const charge = { call: "payments:charge", input: sent };
const settled = { receive: "payments:settled" };
const refusal = (document: object, registry: object = {}): string => {
  try {
    loadWorkflow(document, registry);
    return "loaded";
  } catch (error) {
    return (error as Error).message;
  }
};

test("the name of an op or input in a stored workflow carries no version: the version of the module the registry holds decides it, and the hash records it [sdk.stored.no-version]", () => {
  const stored = { id: "order", steps: { charge, settled } };
  const inCode = ({ ops, inputs }: ReturnType<typeof payments>) =>
    defineWorkflow({
      id: "order",
      steps: {
        charge: call(ops.charge, { input: literal(sent.literal) }),
        settled: receive(inputs.settled),
      },
    }).hash;
  const modules = [payments(1), payments(2)];
  const loaded = modules.map(
    (module) => loadWorkflow(stored, { modules: [module] }).hash,
  );
  expect(loaded).toEqual(modules.map((module) => inCode(module)));
  expect(loaded[0]).not.toBe(loaded[1]);
});

const reading = (path: string) => ({
  id: "order",
  steps: { charge, settled, next: { tool: "x", input: { from: path } } },
});

test("a stored workflow's paths into an op's input and output and a receive's input are checked against the shapes of the registry's modules, as in code [sdk.stored.module-shapes]", () => {
  const registry = { modules: [payments(1)] };
  const refused = (path: string): string => refusal(reading(path), registry);
  expect(refused("steps.charge.output.grantId")).toBe("loaded");
  expect(refused("steps.charge.output.nope")).toBe(
    "workflow order: step next: steps.charge.output.nope cannot resolve: steps.charge.output declares no nope; it is an object of grantId",
  );
  expect(refused("steps.charge.input.nope")).toBe(
    "workflow order: step next: steps.charge.input.nope cannot resolve: steps.charge.input declares no nope; it is an object of message, code, retryAfterMs, retryable, rule",
  );
  expect(refused("steps.settled.output.nope")).toBe(
    "workflow order: step next: steps.settled.output.nope cannot resolve: steps.settled.output declares no nope; it is an object of message, code, retryAfterMs, retryable, rule",
  );
});
