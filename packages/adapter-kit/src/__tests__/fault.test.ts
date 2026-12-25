import { expect, test } from "bun:test";
import { raceAbort } from "../index.ts";

const cause = new Error("docker rm failed");

test("raceAbort rejects with the cause when its work rejects", async () => {
  const { signal } = new AbortController();
  const raced = raceAbort(signal, Promise.reject(cause));
  const late = Bun.sleep(1_000).then(() => "no answer");
  await expect(Promise.race([raced, late])).rejects.toBe(cause);
});

test("raceAbort answers `aborted` and lets go of work that rejects after the abort, or was aborted before", async () => {
  const controller = new AbortController();
  const work = Promise.withResolvers<never>();
  const raced = raceAbort(controller.signal, work.promise);
  controller.abort();
  const aborted = { ok: false, error: { message: "aborted", code: "aborted" } };
  expect(await raced).toEqual(aborted as never);
  // An unhandled rejection of either would fail the test.
  work.reject(cause);
  const already = raceAbort(controller.signal, Promise.reject(cause));
  expect(await already).toEqual(aborted as never);
  await Bun.sleep(1);
});
