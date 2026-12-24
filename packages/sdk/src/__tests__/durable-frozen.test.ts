// An executor hands a director a state that is frozen, which no test of the
// engine over a plain log does.

import { expect, test } from "bun:test";
import { errorOf, problemOf } from "../internal/durable/noted.ts";

test("an end and a park are read off a frozen state", () => {
  const error = Object.freeze({ code: "x", message: "m" });
  const problem = Object.freeze({ why: "gone", step: "a", later: 1 });
  expect(errorOf(Object.freeze({ error }))).toEqual(error);
  expect(problemOf(Object.freeze({ problem }))).toEqual({
    why: "gone",
    step: "a",
  });
});
