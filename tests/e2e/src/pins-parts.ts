// One definition of each kind an author can write, with a run of it, for
// pins.test.ts. A function is hashed by its text: do not touch what stands
// here. Add a new one instead, with a name of its own.

import {
  agent,
  defineModule,
  tool,
  type,
  wasm,
  type Run,
  type Runtime,
} from "@corbits-experimental/core";
import type { ModelReply } from "@corbits-experimental/core/testing";

type Definition = Parameters<Runtime["start"]>[0];
export interface Pinned {
  readonly definition: Definition;
  readonly input: unknown;
  readonly replies?: readonly ModelReply[];
  /** What a caller does beside starting it. */
  readonly act?: (run: Run) => Promise<void>;
}

export const instructions = "Answer in one line.";

export const add = tool({
  name: "add",
  description: "Adds one.",
  input: type({ n: "number" }),
  run: ({ n }) => n + 1,
});
export const take = tool({
  name: "take",
  input: type({ n: "number" }),
  idempotent: true,
  run: ({ n }) => ({ taken: n }),
});
export const bank = defineModule({
  name: "bank",
  ops: {
    rate: {
      input: type({ of: "string" }),
      output: type({ rate: "number" }),
      idempotent: true,
    },
  },
  inputs: { paid: type({ of: "string" }) },
});
/** What answers the ops of `bank`. */
export const adapters = {
  bank: bank.adapter({
    rate: ({ of }) => ({ ok: true, output: { rate: of.length } }),
  }),
};

export const helper = agent({
  name: "helper",
  description: "Answers in one line.",
  instructions,
});
// Exports `words`, which gives "Answer in one line."
export const library = await wasm(
  Buffer.from(
    "AGFzbQEAAAABDwNgAX8Bf2ACf38BfmAAAAIQAQNlbnYGbWVtb3J5AgEBAgMDAgABBxECBWFsbG9jAAAFd29yZHMAAQoRAgUAQYAICwkAQpyAgICAAgsLIgEAQRALHHsib2siOiJBbnN3ZXIgaW4gb25lIGxpbmUuIn0=",
    "base64",
  ),
);
