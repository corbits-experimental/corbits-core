import { expect, test } from "bun:test";
import { timerInput } from "@corbits-experimental/core-protocol";
import {
  defineWorkflow,
  race,
  receive,
  tool,
  wait,
} from "../internal/lower.ts";
import { post } from "./workflow-fixtures.ts";
import { running } from "./workflow-running.ts";

// A race starts its racers on its input; the first to settle for good
// decides it, and every other is stopped `by` it. The
// races of the corpus (conformance/workflow/run/race.jsonl) are here too
// where a racer waits on a module's input, whose shape is TypeScript's.

const DAY = 86_400_000;

test("a waiting racer that settles as it starts (a receive that finds its input) wins before any racer acts, and a racer not started is step.skipped { stepId, by }, by the winner [sdk.workflow.race.start.skipped][sdk.workflow.race.start.order]", () => {
  const settled = defineWorkflow({
    id: "settled",
    steps: {
      pause: wait({ forMs: 1000 }),
      first: race(
        { ask: tool("ask_editor"), letter: receive(post.inputs.letter) },
        { after: ["pause"] },
      ),
    },
  });
  const r = running(settled, null, [post]);
  r.input(post.inputs.letter({ subject: "Paid" }, { id: "l1" }));
  const head = r.events.length;
  r.input(timerInput("wait-pause"));
  const kinds = r
    .since(head)
    .map((line) => line.split(" ").slice(0, 2).join(" "));
  expect(kinds.some((line) => line.startsWith("intent."))).toBe(false);
  expect(kinds).toContain(
    'step.skipped {"stepId":"first-ask","by":"first-letter"}',
  );
});

test("the racer that decides a race releases what every other live racer waits on, as timeoutMs releases it: here an awaited input is abandoned and the deadline timer of a racer that takes timeoutMs cleared [sdk.workflow.race.losers.released][sdk.workflow.race.racer.takes]", () => {
  const held = defineWorkflow({
    id: "held",
    steps: {
      first: race({
        ask: tool("ask_editor", { timeoutMs: DAY }),
        letter: receive(post.inputs.letter),
        soon: wait({ forMs: 1000 }),
      }),
    },
  });
  const r = running(held, "x", [post]);
  const head = r.events.length;
  r.input(timerInput("wait-first-soon"));
  expect(r.since(head).slice(2, 6)).toEqual([
    'timer.cleared {"timerId":"timeout-first-ask-1"}',
    'cancel.propagated {"stepId":"first-ask","by":"first-soon"}',
    'signal.abandoned {"stepId":"first-letter","signalName":"input.post:letter"}',
    'cancel.propagated {"stepId":"first-letter","by":"first-soon"}',
  ]);
});
