// The policies and the undos of the random functions of durable-programs.ts.

import type { Dice } from "./random.ts";

const literal = (value: unknown): object => ({ literal: value });

const ONCE = { retry: { attempts: 1, backoffMs: 0 } };

export const retry = (dice: Dice): object => ({
  retry: {
    attempts: 1 + dice.int(3),
    // The long one doubles to more than the day a wait may last.
    backoffMs: dice.may(0.1) ? 80_000_000 : 1000,
    ...dice.maybe(0.2, () => ({ maxBackoffMs: 500 * dice.int(4) })),
    ...dice.maybe(0.2, () => ({ unless: ["down"] })),
    ...dice.maybe(0.2, () => ({ only: ["port-error", "timeout"] })),
  },
});

// What no undo may be, or be given an output as.
function wrongUndo(dice: Dice): object {
  const call = { call: { tool: "un", with: literal({}) } };
  const what = dice.pick<object>([
    {},
    { gate: { type: "approval" } },
    { sleep: { ms: 1000 } },
    { now: {} },
    { ...call, child: { director: "undoer", with: literal({}) } },
    { ...call, message: {} },
    { ...call, n: 1 },
    { ...call, undo: { ...call, idempotent: true, ...ONCE } },
    { ...call, outputAs: "" },
    { ...call, outputAs: null },
    { ...call, outputAs: 5 },
    { ...call, timeoutMs: 0 },
  ]);
  return { ...what, idempotent: true, ...ONCE };
}

export function undo(dice: Dice): object {
  if (dice.may(0.03)) return wrongUndo(dice);
  // Now and then an undo that is refused: `n` is in its arguments already,
  // or they are no object.
  const outputAs = dice.may(0.05) ? "n" : "got";
  const given = { object: { n: literal(dice.int(9)) } };
  const charge = { object: { amount: literal(-5) } };
  const what = dice.pick([
    { call: { tool: "un", with: given } },
    { call: { tool: "un", with: given } },
    { op: { module: "payments", op: "charge", with: charge } },
    { child: { director: "undoer", with: given } },
  ]);
  // Arguments its module takes only with the output, and only if that is a
  // number: whether it does is known when the undo is sent.
  if (dice.may(0.05)) {
    const op = { module: "payments", op: "charge", with: literal({}) };
    return { op, idempotent: true, ...ONCE, outputAs: "amount" };
  }
  if (dice.may(0.02)) {
    const odd = { call: { tool: "un", with: literal(1) } };
    const named = dice.maybe(0.5, () => ({ outputAs }));
    return { ...odd, idempotent: true, ...ONCE, ...named };
  }
  return {
    ...what,
    idempotent: true,
    ...dice.maybe(0.7, () => ({ outputAs })),
    ...(dice.may(0.3) ? retry(dice) : ONCE),
    ...dice.maybe(0.2, () => ({ timeoutMs: 3000 })),
  };
}
