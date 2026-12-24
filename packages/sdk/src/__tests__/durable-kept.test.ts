// The function kept between two decisions (r[durable.runs.kept]): that it is
// run on and not from its start, and that it is given up where the log is
// not as its last decision left it. That both ways write one log is asked of
// every random run (durable-cases.ts).

import {
  moduleFold,
  type Cause,
  type Command,
  type Director,
  type RunState,
} from "@corbits-experimental/core-protocol";
import { expect, test } from "bun:test";
import { durableDirector } from "../internal/durable/engine.ts";
import { durable } from "../internal/durable/format.ts";
import type { Flow } from "../internal/durable/flow.ts";
import { envelope } from "../internal/conformance/workflow-log.ts";

const CLOCK = "2026-11-24T10:00:00.000Z";

const at = (seq: number, draft: object): never =>
  ({ ...envelope(CLOCK, seq), ...draft }) as never;

// A log told event by event, with what a decision wrote after its cause.
class Told {
  readonly log: never[] = [];

  constructor(readonly runId = "run-1") {
    const trigger = { type: "manual", payload: null };
    const modules = [{ name: "durable", version: 1 }];
    this.add({ kind: "run.started", data: { directorRef: "d", trigger } });
    const resolved = { directorRef: "d", directorHash: "h1", modules };
    this.add({ kind: "director.resolved", data: resolved, causationId: "e1" });
  }

  add(draft: object): { state: RunState; event: never } {
    const event = at(this.log.length + 1, { ...draft, runId: this.runId });
    this.log.push(event);
    return { state: moduleFold([durable]).fold(this.log), event };
  }

  get state(): RunState {
    return moduleFold([durable]).fold(this.log);
  }

  write(commands: readonly Command[]): void {
    for (const command of commands) {
      if (command.type === "append") {
        this.add({ ...command.event, causationId: "e1" });
      } else if (command.type === "issue") {
        const { port, op, intentId, input } = command;
        const data = { intentId, input };
        this.add({ kind: `intent.${port}.${op}`, data });
      }
    }
  }

  // The cause of the next decision: a call's answer.
  answers(intentId: string, content: string): [RunState, Cause] {
    const result = {
      ok: true,
      output: { result: { callId: intentId, content } },
    };
    const data = { intentId, result };
    const { state, event } = this.add({
      kind: "outcome.tools.run",
      data,
      causationId: "e4",
    });
    const intent = this.log.find(
      (e: { kind: string; data: { intentId?: string } }) =>
        e.kind === "intent.tools.run" && e.data.intentId === intentId,
    );
    return [state, { type: "outcome", event, intent } as never];
  }
}

const START: Cause = { type: "started", at: CLOCK };

// Three calls in turn; `starts` counts how often it was run from its start.
function counted(): { director: Director; starts: () => number } {
  let starts = 0;
  const director = durableDirector("d", "h1", function* (flow: Flow) {
    starts += 1;
    const a = yield* flow.call("a", {});
    const b = yield* flow.call("b", { a });
    return yield* flow.call("c", { b });
  });
  return { director, starts: () => starts };
}

test("a function is run from its start once where one process decides [sdk.durable.kept]", () => {
  const { director, starts } = counted();
  const told = new Told();
  told.write(director.decide(told.state, START) as Command[]);
  for (const step of ["a", "b"]) {
    const [state, cause] = told.answers(`${step}-1`, step);
    told.write(director.decide(state, cause) as Command[]);
  }
  expect(starts()).toBe(1);
  expect(told.state.steps["c"]?.phase).toBe("running");
});

test("a function whose last decision was not the one recorded is run from its start [sdk.durable.kept]", () => {
  const { director, starts } = counted();
  const other = counted().director;
  const told = new Told();
  told.write(director.decide(told.state, START) as Command[]);
  // What this process decided is not recorded: another's answer came first.
  const [state, cause] = told.answers("a-1", "one");
  director.decide(state, cause);
  told.log.pop();
  const [recorded, first] = told.answers("a-1", "two");
  told.write(other.decide(recorded, first) as Command[]);
  const next = told.answers("b-1", "b");
  const wanted = other.decide(...next);
  expect(director.decide(...next)).toEqual(wanted);
  expect(starts()).toBe(2);
});

test("a function kept for one run is not another's of the same id [sdk.durable.kept]", () => {
  const { director, starts } = counted();
  for (let nth = 1; nth <= 2; nth += 1) {
    const told = new Told();
    told.write(director.decide(told.state, START) as Command[]);
  }
  expect(starts()).toBe(2);
});

test("the functions of the 64 runs a director decided last are kept, and no more [sdk.durable.kept]", () => {
  const { director, starts } = counted();
  const all = Array.from({ length: 65 }, (_, i) => new Told(`run-${i}`));
  for (const told of all) {
    told.write(director.decide(told.state, START) as Command[]);
  }
  const answer = (told: Told): void => {
    director.decide(...told.answers("a-1", "a"));
  };
  expect(starts()).toBe(65);
  // The first of the 64 kept is run on, and the one before them anew.
  answer(all[1]!);
  expect(starts()).toBe(65);
  answer(all[0]!);
  expect(starts()).toBe(66);
});
