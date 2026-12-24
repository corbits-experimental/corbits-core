import {
  call,
  loop,
  map,
  race,
  run as runStep,
  tool as toolStep,
} from "../../lower.ts";
import type { Director } from "@corbits-experimental/core-protocol";
import type { AnyOp } from "../flow/listed.ts";
import type { Tool } from "../tool.ts";
import type { AnyDirector } from "../typed.ts";
import { poolOf, roundsOf, type AnyRounds } from "./lowered.ts";
import { racersOf } from "./racers.ts";
import { lowered } from "./refs.ts";
import type { Racer, Racers } from "./types.ts";
import type { Calls, Options, Written } from "./written.ts";

type ItemStep = Parameters<typeof map>[0];
type Each = Options & {
  readonly concurrency?: number;
  readonly tolerate?: number;
};

const itemOf = (what: Tool | AnyOp | Director): ItemStep => {
  if ("decide" in what) return runStep(what);
  return "module" in what ? call(what as never) : toolStep(what.name);
};

/** The steps that stand for many. */
export const several = (w: Written): object => ({
  loop: (
    id: string,
    child: AnyDirector,
    input: unknown,
    o: Calls & AnyRounds,
  ) =>
    w.add(id, input, o, (placed) =>
      loop(child, {
        input: lowered(input),
        ...placed,
        ...poolOf(o),
        ...roundsOf(w.where(id), o),
      }),
    ),
  race: (
    id: string,
    input: unknown,
    write: (r: Racers<unknown>) => Readonly<Record<string, Racer<unknown>>>,
    o?: Options,
  ) => {
    const racers = Object.entries(write(racersOf(w.where(id))));
    for (const [, { tool }] of racers) if (tool) w.carry(id, tool);
    const steps = Object.fromEntries(racers.map(([name, r]) => [name, r.step]));
    return w.add(id, input, o, (placed) =>
      race(steps as never, { input: lowered(input), ...placed }),
    );
  },
  each: (
    id: string,
    items: unknown,
    what: Tool | Director | AnyOp,
    { concurrency, tolerate, ...o }: Each = {},
  ) => {
    if (!("decide" in what) && !("module" in what)) w.carry(id, what);
    return w.add(id, items, o, (placed) =>
      map(itemOf(what), {
        input: lowered(items),
        ...placed,
        ...(concurrency ? { concurrency } : {}),
        ...(tolerate ? { tolerate } : {}),
      }),
    );
  },
});
