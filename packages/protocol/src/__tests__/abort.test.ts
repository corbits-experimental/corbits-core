import { expect, test } from "bun:test";
import {
  abortable,
  aborted,
  failed,
  failure,
  type PortResult,
} from "../index.ts";

// What a port answers and rejects with: `abortable`, and the
// builders of a Failure and a failed result.

const settledAs = (promise: Promise<unknown>): Promise<string> =>
  promise.then(
    () => "resolved",
    (error: unknown) => (error as Error).name,
  );

test("abortable rejects with an AbortError when its signal is already aborted or fires before the body settles, and with no signal only runs the body [port.abortable.rejects][port.abortable.no-signal]", async () => {
  expect(
    await settledAs(abortable(AbortSignal.abort(), () => Promise.resolve(1))),
  ).toBe("AbortError");
  const controller = new AbortController();
  const pending = abortable(controller.signal, () => new Promise(() => {}));
  controller.abort();
  expect(await settledAs(pending)).toBe("AbortError");
  expect(
    await abortable(new AbortController().signal, () => Promise.resolve(2)),
  ).toBe(2);
  expect(await abortable(new AbortController().signal, () => 3)).toBe(3);
  expect(await abortable(undefined, () => 4)).toBe(4);
});

test("abortable runs its body synchronously up to the body's first await, before abortable returns [port.abortable.sync]", async () => {
  const steps: string[] = [];
  const pending = abortable(new AbortController().signal, async () => {
    steps.push("before the await");
    await Promise.resolve();
    steps.push("after the await");
  });
  expect(steps).toEqual(["before the await"]);
  await pending;
  expect(steps).toEqual(["before the await", "after the await"]);
});

test("failure builds a Failure from { message, code?, retryable?, retryAfterMs? }, failed the same as a failed result, assignable to any PortResult, and aborted() the failed result coded aborted [port.failed][port.aborted]", () => {
  expect(failure({ message: "gone", code: undefined })).toEqual({
    message: "gone",
  });
  expect(failed({ message: "gone", code: "not-found" })).toEqual({
    ok: false,
    error: { message: "gone", code: "not-found" },
  });
  const slow = {
    message: "slow",
    code: "rate-limited",
    retryable: true,
    retryAfterMs: 500,
  };
  expect(failed(slow).error).toEqual(slow);
  const results: [PortResult<string>, PortResult<{ n: number }>] = [
    failed(slow),
    failed({ message: "gone" }),
  ];
  expect(results.map((result) => result.ok)).toEqual([false, false]);
  expect(aborted()).toEqual({
    ok: false,
    error: { message: "aborted", code: "aborted" },
  });
});
