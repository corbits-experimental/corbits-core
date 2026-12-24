import {
  call,
  compute,
  run as runStep,
  send,
  tool as toolStep,
} from "../../lower.ts";
import type { Director } from "@corbits-experimental/core-protocol";
import type { AnyOp } from "../flow/listed.ts";
import { pure } from "../shape.ts";
import type { Tool } from "../tool.ts";
import type { AnyDirector } from "../typed.ts";
import { poolOf } from "./lowered.ts";
import { lowered } from "./refs.ts";
import type { ByName } from "./types.ts";
import type { Calls, Fn, Sends, Written } from "./written.ts";

const childOf = (child: AnyDirector | ByName): Director =>
  "decide" in child || typeof child.ref === "string"
    ? (child as Director)
    : ({ ...child, ref: lowered(child.ref) } as never);

/** The steps that do one thing. */
export const calling = (w: Written): object => ({
  call: (id: string, what: Tool | AnyOp, input: unknown, o?: Calls) => {
    const isOp = "module" in what;
    if (!isOp) w.carry(id, what);
    return w.add(id, input, o, (placed) => {
      const options = { input: lowered(input), ...placed };
      return isOp ? call(what as never, options) : toolStep(what.name, options);
    });
  },
  run: (
    id: string,
    child: AnyDirector | ByName,
    input: unknown,
    o: Calls = {},
  ) =>
    w.add(id, input, o, (placed) =>
      runStep(childOf(child), {
        input: lowered(input),
        ...placed,
        ...poolOf(o),
      }),
    ),
  send: (id: string, to: string, message: unknown, o: Sends = {}) =>
    w.add(id, message, o, (placed) =>
      send(to, {
        input: lowered(message),
        ...placed,
        ...(o.subject === undefined ? {} : { subject: o.subject }),
      }),
    ),
  compute: (id: string, input: unknown, fn: Fn, o?: Calls) =>
    w.add(id, input, o, (placed) =>
      compute(pure(w.where(id), fn) as never, {
        input: lowered(input),
        ...placed,
      }),
    ),
});
