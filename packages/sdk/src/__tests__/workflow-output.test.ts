import { expect, test } from "bun:test";
import { Failure } from "@corbits-experimental/core-protocol";
import { defineWorkflow, from, run, tool } from "../internal/lower.ts";
import { Log, STARTED } from "./log.ts";
import { apply, childDone, editor, lines } from "./workflow-fixtures.ts";

test("a tool's answer must fit a tool step's returns shape: one that does not fails the step with code invalid-output [sdk.workflow.step.returns.unfit][sdk.workflow.step.returns]", () => {
  const director = defineWorkflow({
    id: "w",
    steps: { look: tool("look", { returns: Failure }) },
  });
  const answered = (content: unknown): string[] => {
    const log = new Log().started({}, "w");
    apply(log, director.decide(log.state(), STARTED));
    const call = {
      call: { id: "look-1", name: "look", arguments: {} },
      grants: [],
    };
    const intent = log.intent("tools", "run", call, "tool-look-1");
    const result = { content, isError: false } as never;
    const done = log.outcome(intent, { ok: true, output: { result } });
    return lines(director.decide(log.state(), done));
  };
  expect(answered('{"message":"seen"}')).toEqual([
    "step.completed look",
    'complete json:{"look":{"message":"seen"}}',
  ]);
  expect(answered("[]")).toEqual([
    "step.failed look",
    "fail invalid-output: step look: its output does not fit: message must be a string (was missing)",
  ]);
});

test("a person's answer to a tool step is checked against its returns shape", () => {
  const director = defineWorkflow({
    id: "w",
    steps: { ask: tool("ask", { returns: Failure }) },
  });
  const answered = (content: string): string[] => {
    const log = new Log().started({}, "w");
    apply(log, director.decide(log.state(), STARTED));
    const call = {
      call: { id: "ask-1", name: "ask", arguments: {} },
      grants: [],
    };
    const intent = log.intent("tools", "run", call, "tool-ask-1");
    const pending = { callId: "ask-1", content: "", pending: { request: "?" } };
    const asked = log.outcome(intent, {
      ok: true,
      output: { result: pending },
    });
    apply(log, director.decide(log.state(), asked));
    const answer = log.cause({
      kind: "input.answer",
      data: { inputId: "a-1", gateId: "answer-ask-1", answer: { content } },
    });
    return lines(director.decide(log.state(), answer)).slice(1);
  };
  expect(answered('{"message":"yes"}')).toEqual([
    "step.completed ask",
    'complete json:{"ask":{"message":"yes"}}',
  ]);
  expect(answered("yes")).toEqual([
    "step.failed ask",
    "fail invalid-output: step ask: its reply is not JSON: yes",
  ]);
});

test("returns on a run is a shape its output must fit: the reply, being text, is parsed as JSON first, what fits is the step's output, and a reply that does not parse or does not fit fails the step with code invalid-output [sdk.workflow.step.returns][sdk.workflow.step.returns.parsed][sdk.workflow.step.returns.unfit]", () => {
  const director = defineWorkflow({
    id: "w",
    steps: { ask: run(editor, { returns: Failure }) },
    output: from("steps.ask.output.message"),
  });
  const reply = (text: string): string[] => {
    const log = new Log().started("hi", "w");
    apply(log, director.decide(log.state(), STARTED));
    const output = { ref: `text:${text}` };
    const done = childDone(log, "ask", 1, { status: "completed", output });
    return lines(director.decide(log.state(), done));
  };
  expect(reply('{"message":"fine"}')).toEqual([
    "step.completed ask",
    'complete json:"fine"',
  ]);
  expect(reply("fine")).toEqual([
    "step.failed ask",
    "fail invalid-output: step ask: its reply is not JSON: fine",
  ]);
  expect(reply('{"code":"x"}')).toEqual([
    "step.failed ask",
    "fail invalid-output: step ask: its output does not fit: message must be a string (was missing)",
  ]);
});
