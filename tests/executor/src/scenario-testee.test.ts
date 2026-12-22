import { expect, test } from "bun:test";
import {
  executorScenarios,
  type ScenarioAnswer,
} from "@corbits-experimental/core-protocol/conformance";
import { answer } from "./scenario-testee.ts";

// The reference executor's testee for subject `executor.scenario`
// (scenario-testee.ts), in process and as the process a runner spawns.

const TESTEE = new URL("./scenario-testee.ts", import.meta.url).pathname;
const found = executorScenarios.find((s) => s.id === "invalid-output");
if (found === undefined) throw new Error("no scenario invalid-output");
// The scenario's world, as a runner gives it (r[scenario.row]).
const { id: _i, rule: _r, rules: _c, expect: _e, ...rest } = found;
const world = {
  ...rest,
  steps: found.steps.map((step) => ("run" in step ? { run: step.run } : step)),
};
const kinds = (log: readonly { kind: string }[]): string[] =>
  log.map((e) => e.kind);

test("the testee says hello with the two subjects it holds, and answers no other [scenario.row]", async () => {
  expect(await answer({ id: 1, op: "hello" })).toEqual({
    id: 1,
    ok: {
      format: 1,
      implementation: "typescript-reference",
      subjects: ["executor.scenario", "runner.scenario"],
    },
  });
  expect(
    await answer({ id: 2, op: "call", subject: "run.replay", given: {} }),
  ).toEqual({ id: 2, unsupported: "no subject run.replay" });
});

test("over stdio the testee answers a scenario's world with what its executor did: the log appended, each call, each release and no problem [scenario.row]", async () => {
  const child = Bun.spawn(["bun", TESTEE], { stdin: "pipe", stdout: "pipe" });
  const request = {
    id: 7,
    op: "call",
    subject: "executor.scenario",
    given: world,
  };
  void child.stdin.write(`${JSON.stringify(request)}\n`);
  void child.stdin.end();
  const [line] = (await new Response(child.stdout).text()).split("\n");
  const reply = JSON.parse(line ?? "") as {
    id: number;
    answer: ScenarioAnswer;
  };
  expect(reply.id).toBe(7);
  expect(reply.answer.problems).toEqual([]);
  expect(kinds(reply.answer.log)).toEqual(kinds(found.expect.log));
  expect(reply.answer.calls.map((c) => c.intentId)).toEqual(["i1"]);
});
