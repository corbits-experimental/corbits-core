import type { Gate, Message, Run, StartOptions } from "../run/types.ts";

/** `runId` names the conversation: begun with the first message, or gone on with where it is there already. What else is said here is for its beginning. */
export interface ChatOptions extends Omit<StartOptions, "trigger"> {
  /** Told once of each gate, which it may answer now or leave to be answered later; told again where it threw. Without it a gate fails the reply with `waits-for-answer`. */
  readonly onGate?: (gate: Gate) => Promise<void> | void;
}
export type Part =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "thinking"; readonly text: string }
  | { readonly type: "tool"; readonly tool: string };
type TextOf<Out> = Out extends object
  ? {
      [K in keyof Out]: Out[K] extends string
        ? string extends Out[K]
          ? K
          : never
        : never;
    }[keyof Out] &
      string
  : never;
/** A reply on its way: await it for the whole, or read its parts as they come. */
export interface Reply<Out> extends PromiseLike<Out>, AsyncIterable<Part> {
  /** The text of one field of a reply with a shape, as it comes. */
  text(
    ...field: Out extends string ? [] : [field: TextOf<Out>]
  ): AsyncIterable<string>;
}
export interface Chat<Out = string> {
  readonly id: string;
  /** A message sent while another is being answered waits its turn. */
  send(message: string | Message): Reply<Out>;
  calls: Run["calls"];
  /** The run it is, once the first message is sent. */
  readonly run: Run;
}
