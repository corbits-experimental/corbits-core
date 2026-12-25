// An input's id held against those a run has taken.
import { expect, test } from "bun:test";
import type { NewInput } from "@corbits-experimental/core-protocol";
import type { One } from "../../internal/app/run/one.ts";
import { pusherOf } from "../../internal/app/run/pushing.ts";

test("an input is given though its id is a name every object has, where a hub serves the ids as a record", async () => {
  const pushed: unknown[] = [];
  const status = { directorRef: "d", status: "running" };
  const door = {
    // As JSON gives it.
    state: () =>
      Promise.resolve({ head: 1, status, inputIds: { taken: true } }),
    push: (_id: string, { data }: NewInput) => {
      pushed.push((data as { inputId: string }).inputId);
      return Promise.resolve();
    },
    events: () => Promise.resolve([{ data: { inputId: "constructor" } }]),
    drive: () => {},
    warn: () => {},
  };
  const one = { door, id: "r" } as unknown as One;
  const push = pusherOf(one, (work) => work());
  const given = (inputId: string) =>
    push({ kind: "input.message", data: { inputId } } as NewInput, {
      wait: false,
    });
  await given("constructor");
  await given("taken");
  expect(pushed).toEqual(["constructor"]);
});
