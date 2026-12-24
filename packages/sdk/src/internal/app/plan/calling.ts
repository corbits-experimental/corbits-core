import type { Director } from "@corbits-experimental/core-protocol";
import type { AnyOp } from "../flow/listed.ts";
import { pure } from "../shape.ts";
import type { Tool } from "../tool.ts";
import type { AnyDirector } from "../typed.ts";
import { poolOf, roundsOf, type AnyRounds } from "./lowered.ts";
import { racersOf } from "./racers.ts";
import { lowered } from "./refs.ts";
import type { ByName, Racer, Racers } from "./types.ts";
import type { Calls, Fn, Options, Sends, Written } from "./written.ts";

type Each = Options & {
  readonly concurrency?: number;
  readonly tolerate?: number;
};

const childOf = (child: AnyDirector | ByName): object =>
  "decide" in child || typeof child.ref === "string"
    ? child
    : { ...child, ref: lowered(child.ref) };

const callOf = (what: Tool | AnyOp): object =>
  "module" in what ? { call: what } : { tool: what.name };
const itemOf = (what: Tool | AnyOp | Director): object =>
  "decide" in what ? { run: what } : callOf(what);

/** The steps that do one thing. */
export const calling = (w: Written): object => ({
  call: (id: string, what: Tool | AnyOp, input: unknown, o?: Calls) => {
    if (!("module" in what)) w.carry(id, what);
    return w.add(id, input, o, (placed) => ({
      ...callOf(what),
      input: lowered(input),
      ...placed,
    }));
  },
  run: (
    id: string,
    child: AnyDirector | ByName,
    input: unknown,
    o: Calls = {},
  ) =>
    w.add(id, input, o, (placed) => ({
      run: childOf(child),
      input: lowered(input),
      ...placed,
      ...poolOf(o),
    })),
  send: (id: string, to: string, message: unknown, o: Sends = {}) =>
    w.add(id, message, o, (placed) => ({
      send: to,
      input: lowered(message),
      ...placed,
      ...(o.subject === undefined ? {} : { subject: o.subject }),
    })),
  compute: (id: string, input: unknown, fn: Fn, o?: Calls) =>
    w.add(id, input, o, (placed) => ({
      compute: pure(w.where(id), fn),
      input: lowered(input),
      ...placed,
    })),
});

/** The steps that stand for many. */
export const several = (w: Written): object => ({
  loop: (
    id: string,
    child: AnyDirector,
    input: unknown,
    o: Calls & AnyRounds,
  ) =>
    w.add(id, input, o, (placed) => ({
      loop: child,
      input: lowered(input),
      ...placed,
      ...poolOf(o),
      ...roundsOf(w.where(id), o),
    })),
  race: (
    id: string,
    input: unknown,
    write: (r: Racers<unknown>) => Readonly<Record<string, Racer<unknown>>>,
    o?: Options,
  ) => {
    const racers = Object.entries(write(racersOf(w.where(id))));
    for (const [, { tool }] of racers) if (tool) w.carry(id, tool);
    const race = Object.fromEntries(racers.map(([name, r]) => [name, r.step]));
    return w.add(id, input, o, (placed) => ({
      race,
      input: lowered(input),
      ...placed,
    }));
  },
  each: (
    id: string,
    items: unknown,
    what: Tool | Director | AnyOp,
    { concurrency, tolerate, ...o }: Each = {},
  ) => {
    if (!("decide" in what) && !("module" in what)) w.carry(id, what);
    return w.add(id, items, o, (placed) => ({
      map: itemOf(what),
      input: lowered(items),
      ...placed,
      ...(concurrency ? { concurrency } : {}),
      ...(tolerate ? { tolerate } : {}),
    }));
  },
});
