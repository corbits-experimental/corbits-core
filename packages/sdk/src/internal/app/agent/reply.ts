import type { After } from "../../lower.ts";
import {
  jsonRef,
  lastReply,
  refValue,
  textOf,
  type Command,
  type RunState,
  type Turn,
} from "@corbits-experimental/core-protocol";
import { read, schemaOf, type Shape } from "../shape.ts";

/** What an agent is held to in its reply. */
export interface Held {
  readonly name: string;
  readonly output: Shape | undefined;
  readonly turnsPerReply: number | undefined;
}

/** What the model is told of the shape its reply has to have. */
export const toldOf = (output: Shape | undefined): string =>
  output === undefined
    ? ""
    : `\n\nReply with JSON only, and no fence, of this JSON Schema:\n${JSON.stringify(schemaOf(output))}`;

// A model that cannot give the shape in so many replies will not in more.
const TRIES = 3;
const ASKED_AGAIN = ". Reply again with JSON only.";

/** How often in a row the model has been asked again for the reply it owes, and why the last time. */
function askedAgain(turns: readonly Turn[]): {
  readonly times: number;
  readonly why: string;
} {
  const said = turns
    .filter(({ role }) => role === "user")
    .map((turn) => textOf(turn));
  const other = said.findLastIndex((text) => !text.endsWith(ASKED_AGAIN));
  const why = said.at(-1)?.slice(0, -ASKED_AGAIN.length) ?? "";
  return { times: said.length - 1 - other, why };
}

const turnsOf = ({ conversation }: RunState): Turn[] =>
  conversation.map(({ turn }) => turn);

/** Asks again for a reply that does not fit, or fails where that was done often enough. */
export function shaped(held: Held, state: RunState): After | undefined {
  const why = misfit(held, lastReply(state));
  if (why === undefined) return undefined;
  if (askedAgain(turnsOf(state)).times + 1 < TRIES)
    return { show: why + ASKED_AGAIN };
  const message = `agent ${held.name} gave ${String(TRIES)} replies in a row that do not fit. ${why}`;
  return { fail: { code: "invalid-output", message } };
}

// Why a reply does not fit; undefined where it does, or where any does.
function misfit({ output }: Held, reply: unknown): string | undefined {
  if (!output) return undefined;
  try {
    read(output, reply, "Your reply does not fit");
    return undefined;
  } catch (error) {
    return (error as Error).message;
  }
}

type Failing = Extract<Command, { type: "fail" }>;
function tired(c: Failing, held: Held, turns: readonly Turn[]): Command {
  const { name, turnsPerReply } = held;
  const most = String(turnsPerReply ?? 50);
  const { times, why } = askedAgain(turns);
  const error =
    times === 0
      ? {
          ...c.error,
          message: `agent ${name} took ${most} turns for one reply and was not done`,
        }
      : {
          ...c.error,
          code: "invalid-output",
          message: `agent ${name} was asked again until limits.turnsPerReply (${most}), and its reply still does not fit. ${why}`,
        };
  return { ...c, error };
}

/** Its reply with a shape ends the run as data, so that whoever reads the log by a path finds its parts. */
export function ending(
  c: Command,
  held: Held,
  { state, all }: { state: RunState; all: readonly Command[] },
): Command {
  if (c.type === "fail" && c.error.code === "max-turns") {
    // The turn that asks again may be of this very decision.
    const now = all.flatMap((one) =>
      one.type === "append" && one.event.kind === "turn.appended"
        ? [one.event.data.turn]
        : [],
    );
    return tired(c, held, [...turnsOf(state), ...now]);
  }
  if (c.type !== "complete" || !held.output) return c;
  try {
    const output = read(held.output, refValue(c.output), held.name);
    return { ...c, output: jsonRef(output) };
  } catch {
    return c;
  }
}
