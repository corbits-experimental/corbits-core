// What a module's handles infer, checked by the compiler: every line below
// compiles with no cast, and each `@ts-expect-error` is a mistake that must
// not. `bun run typecheck` fails if one of them starts to compile.

import { expect, test } from "bun:test";
import { type } from "arktype";
import {
  type Cause,
  type Command,
  type Director,
  type ExecutorOptions,
  type ExecutorPorts,
  type Inference,
  type PortResult,
  type OpInput,
  type OpOutput,
  type Received,
  type RunState,
  defineModule,
  definePayload,
  type SourceUsage,
} from "../index.ts";

const payments = defineModule({
  name: "payments",
  version: 2,
  events: { refunded: type({ chargeId: "string" }) },
  ops: {
    charge: {
      input: type({ amount: "number", currency: "string" }),
      output: type({ chargeId: "string" }),
      idempotent: true,
    },
  },
  inputs: { receipt: type({ chargeId: "string", paid: "boolean" }) },
  state: {
    init: () => ({ charged: 0, paid: [] as string[] }),
    reduce: (state, event) => {
      if (event.class === "outcome" && event.result.ok) {
        return { ...state, charged: state.charged + 1 };
      }
      if (event.class === "input" && event.data.paid) {
        return { ...state, paid: [...state.paid, event.data.chargeId] };
      }
      return state;
    },
  },
});

const notes = defineModule({
  name: "notes",
  events: { added: type({ text: "string" }) },
});

export const director: Director = {
  ref: "order",
  hash: "order-v1",
  modules: [payments, notes],
  decide(state: RunState, cause: Cause): Command[] {
    if (cause.type === "started") {
      return [
        payments.ops.charge.issue({ amount: 5, currency: "EUR" }, "c1"),
        notes.events.added.append({ text: "charging" }),
      ];
    }
    const charged: PortResult<{ chargeId: string }> | undefined =
      payments.ops.charge.outcome(cause);
    const receipt: Received<{ chargeId: string; paid: boolean }> | undefined =
      payments.inputs.receipt.read(cause);
    const total: number = payments.read(state).charged;
    const added: readonly { text: string }[] = notes.read(state).added;
    if (charged?.ok && charged.output.chargeId !== "" && total > 0) return [];
    const sender: string | undefined = receipt?.principal;
    const id: string | undefined = receipt?.inputId;
    const paid: boolean | undefined = receipt?.data.paid;
    const asked: { amount: number; currency: string } | undefined =
      payments.ops.charge.issued(cause);
    if (sender === id && paid === undefined && asked?.amount === 0) return [];
    return receipt && added.length > 0 ? [{ type: "complete" }] : [];
  },
};

export const adapter = payments.adapter({
  charge: (input, context) => {
    const amount: number = input.amount;
    const chargeId = `${context.intentId}-${String(amount)}`;
    return { ok: true, output: { chargeId } };
  },
});

// An op's own input and output types, named from its handle.
type Charge = OpInput<typeof payments.ops.charge>;
type Charged = OpOutput<typeof payments.ops.charge>;
export const charge: Charge = { amount: 5, currency: "EUR" };
export const answered: Charged = { chargeId: "ch_1" };

// A typed value in an `unknown` slot, and a child's end, read back with no
// cast.
const refund = definePayload(
  "payments.refund-approval",
  type({ amount: "number", limit: "number" }),
);
export function slots(request: unknown, cause: Cause): void {
  const shown: { amount: number; limit: number } | undefined =
    refund.read(request);
  const ended =
    cause.type === "input" && cause.event.kind === "input.childEnded"
      ? cause.event.data
      : undefined;
  const status: "completed" | "failed" | "cancelled" | undefined =
    ended?.end.status;
  const spent: readonly SourceUsage[] | undefined = ended?.end.usage;
  void [shown, status, spent];
}

export const pushed = payments.inputs.receipt(
  { chargeId: "ch_1", paid: true },
  { id: "evt_1" },
);

export function mistakes(cause: Cause): void {
  // @ts-expect-error a field the op's input does not have
  payments.ops.charge.issue({ amount: 5, currency: "EUR", tip: 1 });
  // @ts-expect-error a field of the wrong type
  payments.ops.charge.issue({ amount: "5", currency: "EUR" });
  // @ts-expect-error an event the module does not have
  notes.events.removed.append({ text: "x" });
  // @ts-expect-error an input's data of the wrong shape
  payments.inputs.receipt({ chargeId: 1, paid: true }, { id: "evt_1" });
  // @ts-expect-error an input pushed with no id would append twice
  payments.inputs.receipt({ chargeId: "ch_1", paid: true });
  // @ts-expect-error the state has no such field
  void payments.read({} as RunState).refunds;
  const result = payments.ops.charge.outcome(cause);
  // @ts-expect-error the output has no such field
  if (result?.ok) void result.output.amount;
  // @ts-expect-error the op's input has no such field
  void payments.ops.charge.issued(cause)?.chargeId;
  // @ts-expect-error what an input handle reads is the input, not its data
  void payments.inputs.receipt.read(cause)?.paid;
  // @ts-expect-error a payload's data of the wrong shape
  refund.make({ amount: "5", limit: 10 });
  // @ts-expect-error an op's output is not its input
  const wrong: Charge = { chargeId: "ch_1" };
  void wrong;
  payments.adapter({
    // @ts-expect-error an adapter answering the wrong output
    charge: () => ({ ok: true, output: { id: "x" } }),
  });
}

// What every node's `ports` is checked against (`createExecutor`,
// `createLocalRuntime`, `createWorker`).
declare function node<const P extends ExecutorPorts>(
  options: Pick<ExecutorOptions<P>, "ports">,
): void;

export function portMistakes(
  stores: Pick<ExecutorPorts, "logStore" | "lease" | "inbox">,
  inference: Inference,
): void {
  node({ ports: { ...stores, inference, payments: adapter } });
  // @ts-expect-error a misspelt port is no module's adapter
  node({ ports: { ...stores, inferenc: inference } });
  // @ts-expect-error under a module's name, only its adapter
  node({ ports: { ...stores, payments: { charge: () => ({ ok: true }) } } });
  // @ts-expect-error a module's adapter under another module's name
  node({ ports: { ...stores, billing: adapter } });
}

// A director given its causes as `decide` declares them: a module's handles
// read them as they are, and the kernel's still narrow by type.
export const reacting: Director = {
  ref: "reacting",
  hash: "reacting-v1",
  modules: [payments],
  decide(_state, cause) {
    const receipt = payments.inputs.receipt.read(cause);
    const charged = payments.ops.charge.outcome(cause);
    if (receipt?.data.paid || charged?.ok) return [{ type: "complete" }];
    switch (cause.type) {
      case "started":
        return [payments.ops.charge.issue({ amount: 5, currency: "EUR" })];
      case "input":
      case "outcome":
        return [];
    }
  },
};

test("an input built with no `id` does not compile, and throws where it is built [module.handles.input-id]", () => {
  const push = payments.inputs.receipt as unknown as (data: unknown) => void;
  expect(() => push({ chargeId: "ch_1", paid: true })).toThrow(
    "input.payments:receipt: give the input's id",
  );
});

test("`inputs.<i>(data, { id, principal?, sigs? })` builds the `NewInput`, its id `<module>:<id>`, with the `principal` and `sigs` given [module.handles.input]", () => {
  const sigs = [{ key: "ed25519-party", sig: "signed" }];
  const data = { chargeId: "ch_1", paid: true };
  const options = { id: "evt_1", principal: "party", sigs };
  expect(payments.inputs.receipt(data, options)).toEqual({
    kind: "input.payments:receipt",
    data: { inputId: "payments:evt_1", principal: "party", sigs, data },
  });
});

test("handles build the commands and inputs the kernel wraps [module.handles][module.handles.input]", () => {
  expect(
    payments.ops.charge.issue({ amount: 5, currency: "EUR" }, "c1"),
  ).toEqual({
    type: "module",
    kind: "intent.payments:charge",
    data: { amount: 5, currency: "EUR" },
    intentId: "c1",
  });
  expect(pushed).toEqual({
    kind: "input.payments:receipt",
    data: { inputId: "payments:evt_1", data: { chargeId: "ch_1", paid: true } },
  });
  expect(payments.ops.charge.ref).toBe("payments@2/charge");
  expect(notes.version).toBe(1);
});
