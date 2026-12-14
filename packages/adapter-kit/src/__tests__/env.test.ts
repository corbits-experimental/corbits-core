import { expect, test } from "bun:test";
import { listOf, required } from "../index.ts";

test("a required variable is its value, and missing or empty names only the variable", () => {
  expect(required({ TOKEN: "s3cret" }, "TOKEN")).toBe("s3cret");
  expect(() => required({}, "TOKEN")).toThrow(new Error("TOKEN must be set"));
  expect(() => required({ TOKEN: "" }, "TOKEN")).toThrow(
    new Error("TOKEN must be set"),
  );
});

test("a list is comma-separated, trimmed, without empty items, and empty when unset", () => {
  expect(listOf({ L: " a, b ,,c ," }, "L")).toEqual(["a", "b", "c"]);
  expect(listOf({ L: "" }, "L")).toEqual([]);
  expect(listOf({}, "L")).toEqual([]);
});
