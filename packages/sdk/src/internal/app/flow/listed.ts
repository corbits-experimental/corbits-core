import type { OpHandle } from "@corbits-experimental/core-protocol";
import type { Tool } from "../tool.ts";
import type { Typed } from "../typed.ts";

/** A module's op, whatever it takes and gives. */
export type AnyOp = Omit<OpHandle<never, unknown>, "issued">;
export type Callable = Tool | AnyOp;
export type InOf<W> =
  W extends OpHandle<infer I, infer _>
    ? I
    : W extends { readonly "~types"?: { readonly in: infer I } }
      ? I
      : never;
export type OutOf<W> =
  W extends OpHandle<infer _, infer O>
    ? O
    : W extends { readonly "~types"?: { readonly out: infer O } }
      ? O
      : never;

/** What a workflow with no `uses` may call. */
export interface Nothing {
  readonly "this workflow says no uses": never;
}
export type UsedBy<U extends readonly unknown[]> = U extends readonly []
  ? Nothing
  : U[number];

/** What of a workflow's `uses` may be called. */
type CallableOf<U> = U extends { readonly ops: infer O } ? O[keyof O] : U;
type NameOf<W> = W extends { readonly name: infer N extends string }
  ? N
  : "this";
/** Refuses, in the editor, what the workflow's `uses` does not hold. A plain `Flow` holds nobody to it. */
export type Listed<U, W, As = CallableOf<U>> = [U] extends [never]
  ? unknown
  : W extends As
    ? unknown
    : `${NameOf<W>} is not in this workflow's uses: add it there`;
/** Refuses, in the editor, to wait for the end of a conversation. */
export type Ending<D> = D extends { readonly open: true }
  ? `${NameOf<D>} has conversation: true and never ends: give an agent without it`
  : unknown;
export type AnyDefinition = Typed<unknown, unknown>;
