import { expect, test } from "bun:test";
import { thrownMessage } from "@corbits-experimental/core-protocol";
import { setup } from "./harness.ts";

const unprintable = {
  toString(): string {
    throw new Error("not printable");
  },
};

test.each([
  [
    "thrownMessage of an Error is its message [exec.decide.thrown-message]",
    new Error("blew up"),
    "blew up",
  ],
  [
    "thrownMessage of any other value is its string form [exec.decide.thrown-message]",
    42,
    "42",
  ],
  [
    "thrownMessage of a value whose string form throws is `a thrown <type>` [exec.decide.thrown-message]",
    unprintable,
    "a thrown object",
  ],
])("%s", (_name, thrown, message) => {
  expect(thrownMessage(thrown)).toBe(message);
});

// The commands an executor refuses and the outputs it cannot record are
// scenarios; a thrown value no JSON
// file can hold is here.
test("a decide that throws a value whose toString throws still fails the run with director-error, what was thrown named `a thrown object` [exec.decide.thrown-message]", async () => {
  const director = {
    ref: "throwing",
    hash: "throwing-1",
    decide: (): never => {
      throw unprintable;
    },
  };
  const { events, start } = await setup({}, director);
  expect((await start()).status).toBe("done");
  expect((await events()).at(-1)?.data).toMatchObject({
    error: {
      code: "director-error",
      message: expect.stringContaining("a thrown object"),
    },
  });
});
