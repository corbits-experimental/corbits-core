import { expect, test } from "bun:test";
import { defineModule, Failure } from "@corbits-experimental/core-protocol";
import {
  call,
  defineWorkflow,
  loadWorkflow,
  race,
  tool,
  wait,
  type WorkflowStep,
} from "../index.ts";

// What `defineWorkflow` refuses of a race before any run,
// where no stored workflow can say it: the rest is in the corpus
// (conformance/workflow/stored/race.jsonl), by code.

const ask = tool("ask");
const soon = wait({ forMs: 1000 });
const pay = defineModule({
  name: "pay",
  ops: { charge: { input: Failure, output: Failure } },
});
const define = (steps: Record<string, unknown>, output?: unknown) => () =>
  defineWorkflow({
    id: "w",
    steps: steps as Record<string, WorkflowStep>,
    ...(output ? { output: output as never } : {}),
  });

test.each<[string, Record<string, unknown>, RegExp]>([
  [
    "defineWorkflow refuses a race that takes retry: give a racer its own [sdk.workflow.define.refuses#race-deadline][sdk.workflow.race.no-deadline]",
    {
      r: { ...race({ a: ask, b: soon }), retry: { attempts: 2, backoffMs: 1 } },
    },
    /step r: a race takes no retry; give a racer its own$/u,
  ],
  [
    "defineWorkflow refuses a call as a racer, which acts and cannot be unsent once it is cancelled [sdk.workflow.define.refuses#racer-kind][sdk.workflow.race.not-racers]",
    { r: race({ a: call(pay.ops.charge) as never, b: soon }) },
    /step r: racer a: a call does not race/u,
  ],
])("%s", (_name, steps, refused) => {
  expect(define(steps)).toThrow(refused);
});

test("a race stored as JSON loads to the same director, with the same hash, as in code [sdk.stored.same-hash]", () => {
  const steps = {
    answer: race({
      approved: tool("ask_editor"),
      expired: wait({ forMs: 1000 }),
    }),
  };
  const code = defineWorkflow({ id: "w", steps });
  const doc = {
    id: "w",
    steps: {
      answer: {
        race: {
          approved: { tool: "ask_editor" },
          expired: { wait: { forMs: 1000 } },
        },
      },
    },
  };
  expect(loadWorkflow(doc).hash).toBe(code.hash);
});
