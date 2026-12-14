import { expect, test } from "bun:test";
import { type } from "arktype";
import {
  type Cause,
  type InputEvent,
  type IntentEvent,
  type OutcomeEvent,
  defineModule,
  definePayload,
} from "../index.ts";
import { ev, restart } from "./transitions.ts";

const payments = defineModule({
  name: "payments",
  ops: {
    charge: {
      input: type({ amount: "number" }),
      output: type({ chargeId: "string" }),
    },
  },
  inputs: { receipt: type({ chargeId: "string" }) },
});

const inputCause = (kind: string, data: unknown): Cause => ({
  type: "input",
  event: ev(kind, data) as InputEvent,
});

test("`ops.<o>.outcome(cause)` returns the op's result and `.issued(cause)` what it was called with when the cause is its outcome, and neither anything of another cause [module.handles.op-read]", () => {
  restart();
  const intent = ev("intent.payments:charge", {
    intentId: "c1",
    input: { amount: 5 },
  }) as IntentEvent;
  const result = { ok: true, output: { chargeId: "ch" } };
  const answer = { intentId: "c1", result };
  const event = ev("outcome.payments:charge", answer, { causationId: "e1" });
  const cause: Cause = {
    type: "outcome",
    event: event as OutcomeEvent,
    intent,
  };
  expect(payments.ops.charge.issued(cause)).toEqual({ amount: 5 });
  expect(payments.ops.charge.outcome(cause)).toMatchObject(result);
  expect(payments.ops.charge.outcome({ type: "started", at: "" })).toBe(
    undefined,
  );
  expect(payments.ops.charge.issued({ type: "started", at: "" })).toBe(
    undefined,
  );
});

test("`inputs.<i>.read(cause)` returns the input as the run took it, `{ name; inputId; principal?; data; seq }` [director.cause.module.handles][module.handles.input-read]", () => {
  restart();
  const cause = inputCause("input.payments:receipt", {
    inputId: "payments:r1",
    principal: "user:ana",
    data: { chargeId: "ch" },
  });
  expect(payments.inputs.receipt.read(cause)).toEqual({
    name: "receipt",
    inputId: "payments:r1",
    principal: "user:ana",
    data: { chargeId: "ch" },
    seq: 1,
  });
});

test("a payload is read back only when its kind and data fit [payload.read]", () => {
  const refund = definePayload("refund", type({ amount: "number" }));
  expect(refund.make({ amount: 5 })).toEqual({
    kind: "refund",
    data: { amount: 5 },
  });
  expect(refund.read({ kind: "refund", data: { amount: 5 } })).toEqual({
    amount: 5,
  });
  expect(refund.read({ kind: "other", data: { amount: 5 } })).toBeUndefined();
  expect(refund.read({ kind: "refund", data: { amount: "5" } })).toBe(
    undefined,
  );
  expect(refund.read("refund")).toBeUndefined();
});
