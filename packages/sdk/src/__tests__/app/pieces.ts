import {
  agent,
  defineModule,
  Failed,
  isFailed,
  pending,
  tool,
  type,
  type Model,
} from "../../index.ts";
import { scripted } from "../../testing.ts";

/** The code a promise fails with, what it gives as `{ gave }`, or `HANGS`. */
export function code(p: PromiseLike<unknown>): Promise<unknown> {
  const settled = async (): Promise<unknown> => {
    try {
      return { gave: await p };
    } catch (error) {
      return isFailed(error) ? error.code : String(error);
    }
  };
  return Promise.race([settled(), Bun.sleep(3000).then(() => "HANGS")]);
}
/** What a function throws, in words. */
export function thrown(make: () => unknown): string {
  try {
    make();
    return "";
  } catch (error) {
    return (error as Error).message;
  }
}

export const refunds: number[] = [];
export const refund = tool({
  name: "refund",
  input: type({ cents: "number" }),
  approve: ({ cents }) => cents > 100,
  run: ({ cents }) => {
    refunds.push(cents);
    return { refunded: cents };
  },
});
export const ask = tool({
  name: "ask",
  input: type({ q: "string" }),
  run: ({ q }) => pending<string>({ q }),
});
export const add = tool({
  name: "add",
  input: type({ n: "number" }),
  run: ({ n }) => n + 1,
});
export const breaks = tool({
  name: "breaks",
  input: type({ n: "number" }),
  run: ({ n }) => {
    if (n % 2) throw new Failed({ code: "odd", message: "odd" });
    return n;
  },
});
export const bank = defineModule({
  name: "bank",
  inputs: { paid: type({ of: "string" }) },
});
/** The input that `of` has paid. */
export const paid = (of: string): ReturnType<typeof bank.inputs.paid> =>
  bank.inputs.paid({ of }, { id: of });
export const clerk = agent({
  name: "clerk",
  instructions: "x",
  tools: [refund, ask],
});
export const talker = agent({
  name: "talker",
  instructions: "x",
  tools: [refund, ask],
  conversation: true,
});
/** A model that asks for a large refund and then says it is done. */
export const big = (): ReturnType<typeof scripted> =>
  scripted([refund.calls({ cents: 900 }), "done"]);
/** A model that always says the same. */
export const model = (says: string, as = "m"): Model => ({
  source: { sourceId: as, model: says },
  open: scripted([says, says, says]),
});
