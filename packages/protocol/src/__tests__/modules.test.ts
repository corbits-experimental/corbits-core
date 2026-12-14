import { expect, test } from "bun:test";
import { type } from "arktype";
import {
  type Event,
  defineModule,
  fillEvents,
  readRun,
  spillEvents,
} from "../index.ts";
import { moduleAdapterCases } from "../conformance/index.ts";
import { conformance } from "../conformance/bun.ts";
import { restart, runStarted } from "./transitions.ts";
import { mapBlobs } from "../conformance/cases/executor-versions.ts";

const payments = defineModule({
  name: "payments",
  events: { noted: type({ text: "string" }) },
  ops: {
    charge: {
      input: type({ amount: "number" }),
      output: type({ chargeId: "string" }),
      idempotent: true,
    },
  },
  inputs: { receipt: type({ chargeId: "string" }) },
});

test("`readRun`'s `absent` lists every value the events' `blobs` name that the events do not hold, and none once they are filled [module.read.absent]", async () => {
  const blobs = mapBlobs();
  const trigger = { type: "manual", payload: "the whole request" };
  const begun = { kind: "run.started", data: { directorRef: "p", trigger } };
  const [spilled] = await spillEvents(blobs, "run-1", [begun], { over: 0 });
  restart();
  const stored = [{ ...runStarted(), ...spilled } as Event];
  const [entry] = stored[0]?.blobs ?? [];
  const read = readRun(stored);
  expect(read.ok && read.absent).toEqual([
    {
      seq: 1,
      kind: "run.started",
      path: "/trigger/payload",
      blob: entry?.blob ?? "",
    },
  ]);
  const filled = await fillEvents(blobs, "run-1", stored);
  const whole = readRun(filled.events);
  expect(whole.ok && whole.absent).toEqual([]);
});

// A payments adapter as a module's author would write one, held to what
// every module adapter must do.
const charged = new Map<string, string>();
const aborted = {
  ok: false,
  error: { message: "aborted", code: "aborted" },
} as const;
conformance(
  "a module's adapter",
  () =>
    Promise.resolve({
      port: payments.adapter({
        charge: (_input, { key }, signal) => {
          if (signal.aborted) return aborted;
          const chargeId = charged.get(key) ?? `ch-${String(charged.size + 1)}`;
          charged.set(key, chargeId);
          return { ok: true, output: { chargeId } };
        },
      }),
    }),
  moduleAdapterCases,
  { module: payments, calls: { charge: { amount: 5 } } },
);
