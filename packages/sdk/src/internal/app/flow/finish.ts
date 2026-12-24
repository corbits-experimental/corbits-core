import { json } from "../json.ts";
import type { Flowing, Made } from "./made.ts";
import { Step } from "./step.ts";

const isStep = (v: object): boolean =>
  v instanceof Step || (Symbol.iterator in v && "next" in v);

// Where in what a workflow gave back a step stands that nobody waited for.
function stepIn(
  gave: unknown,
  at: string,
  seen: Set<object>,
): string | undefined {
  if (typeof gave !== "object" || gave === null || seen.has(gave)) {
    return undefined;
  }
  if (isStep(gave)) return at;
  seen.add(gave);
  return Object.entries(gave)
    .values()
    .map(([key, one]) => stepIn(one, at === "" ? key : `${at}.${key}`, seen))
    .find((found) => found !== undefined);
}

/** What the function gave back, once all it made is waited for. */
export function finished(gave: unknown, made: Made): unknown {
  made.check();
  const at = stepIn(gave, "", new Set());
  if (at === undefined) return json(gave);
  return made.wrong(
    "never-waited-for",
    at === ""
      ? "the workflow gave back a step: write return yield* .."
      : `the workflow gave back a step in ${at}: write ${at}: yield* ..`,
  );
}

// What the function waits with is a step's own; anything else was given with a plain `yield`.
function waited(on: unknown, made: Made): void {
  made.check();
  if (on === undefined || typeof on === "number") return;
  made.wrong(
    "never-waited-for",
    "yield was given what is no step: write yield* before a step and before a helper of your own; what else there is to await belongs in a tool",
  );
}

/** Runs the function to its end. What one waiter put aside may be what another waits for: it is asked before the run rests. */
export function* through(
  flowing: Flowing<unknown>,
  mail: { isNew: boolean },
  made: Made,
): Flowing<unknown> {
  let at = flowing.next();
  for (; !at.done; at = flowing.next()) {
    try {
      waited(at.value, made);
    } catch (mistake) {
      // Else the steps of a group that waits here would be begun yet.
      flowing.return(null);
      throw mistake;
    }
    if (!mail.isNew) yield at.value;
    mail.isNew = false;
  }
  return at.value;
}
