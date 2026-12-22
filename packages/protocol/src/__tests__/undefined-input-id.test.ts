import { expect, test } from "bun:test";
import { runState, validateTransition, type Event } from "../index.ts";
import { log } from "./transitions.ts";

// JSON has no undefined, so no row can show this: a writer in this language
// may hand over an event whose data has the key and no value.
const message = (named: { inputId: string | undefined }): [string, unknown] => [
  "input.message",
  { ...named, message: { content: "hi" } },
];
const events = log(
  "undefined-input",
  [
    "run.started",
    { directorRef: "p", trigger: { type: "manual", payload: null } },
  ],
  ["director.resolved", { directorRef: "p", directorHash: "h1" }],
  message({ inputId: undefined }),
  message({ inputId: "m1" }),
);

test("a fold takes an inputId set to undefined for none, and the ids after it", () => {
  const { inputIds } = runState.fold(events);
  expect(JSON.stringify(inputIds)).toBe('{"m1":true}');
});

test("a transition whose inputId is undefined is checked as one without", () => {
  const [started, resolved, unnamed] = events;
  if (!started || !resolved || !unnamed) throw new Error("three events");
  const { causationId: _, ...input } = unnamed;
  expect(
    validateTransition(runState.fold([started, resolved]), input as Event),
  ).toEqual({
    ok: true,
  });
});
