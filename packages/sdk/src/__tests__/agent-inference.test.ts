// What an agent decides on its trigger, its replies and their failures is
// data (agent/decide.jsonl). What stays is the wording a shape library
// gives a trigger that does not fit, which the rows match only by the parts
// the rule names.

import { expect, test } from "bun:test";
import { agent } from "./agent-fixtures.ts";
import { Log, STARTED } from "./log.ts";

test("a trigger whose `conversation` is not a list of `Turn`s fails the run, its message in the reference's wording `trigger payload: conversation: value at [<turn>].<field> must be ...` [sdk.agent.failure.trigger]", () => {
  const log = new Log().started({ conversation: [{ role: "nobody" }] });
  expect(agent.decide(log.state(), STARTED)).toEqual([
    {
      type: "fail",
      error: {
        message: expect.stringMatching(
          /^trigger payload: conversation: .*value at \[0\]\.role must be "assistant", "system" or "user" \(was "nobody"\)$/u,
        ),
        code: "invalid-trigger",
      },
    },
  ]);
});
