import type { ToolUse } from "@corbits-experimental/core-adapter-kit";
import type { PortContext } from "@corbits-experimental/core-protocol";
import { Failed } from "./failed.ts";
import { wasAsked } from "./asked.ts";
import { serving, toolsOf, type Asks } from "./serving.ts";

/** What stands for approval: yes, a reason to ask, or a function of the input that says either. */
export type Approve<In> =
  | true
  | string
  | ((
      input: In,
      context: PortContext,
    ) => boolean | string | Promise<boolean | string>);

const NOT_ASKED = undefined;

// A call that does not fit asks nobody: it is refused with its words when it runs.
function fits<In>(
  fit: (args: unknown) => In,
  args: unknown,
): { readonly input: In } | undefined {
  try {
    return { input: fit(args) };
  } catch {
    return NOT_ASKED;
  }
}

/** What asks before a call, where the tool says `approve`. */
export function asking<In>(
  name: string,
  approve: Approve<In> | undefined,
  fit: (args: unknown) => In,
): Asks | undefined {
  if (approve === undefined) return approve;
  return async (args, context) => {
    const given = fits(fit, args);
    if (!given) return NOT_ASKED;
    const says =
      typeof approve === "function"
        ? await approve(given.input, context)
        : approve;
    // Only a plain no lets it through: a rule that gives nothing, or an empty reason, was not finished.
    if (says === false) return NOT_ASKED;
    return typeof says === "string" && says !== ""
      ? says
      : `${name} needs a person.`;
  };
}

// Whether the node that runs this call is one that asked `asks` of it first, and the run's log says that this very call was let through.
async function isAsked(
  asks: Asks,
  name: string,
  { context: { runId, intentId } }: ToolUse,
): Promise<boolean> {
  const cycle = serving();
  if (cycle?.runId !== runId) return false;
  if (!toolsOf(cycle).some((one) => one.asks === asks)) return false;
  return wasAsked(await cycle.log(), intentId, name);
}

/** Refuses a call that a person must approve where nobody asked for it. */
export async function checkAsked(
  asks: Asks | undefined,
  name: string,
  use: ToolUse,
): Promise<void> {
  if (!asks || (await isAsked(asks, name, use))) return;
  throw new Failed({
    code: "nobody-asks",
    message: `${name} says that a person must approve, and nobody was asked about this call: put it in the tools of an agent that a runtime() or worker() of core runs. A director written by hand, or a layer of extend, that makes the call itself has to ask first`,
  });
}
