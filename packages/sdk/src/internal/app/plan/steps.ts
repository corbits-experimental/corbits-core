import type { InputHandle } from "@corbits-experimental/core-protocol";
import { ms, type Duration } from "../json.ts";
import { calling, several } from "./calling.ts";
import { takesOf } from "./lowered.ts";
import type { Whole } from "./ref.ts";
import { lowered, refTo } from "./refs.ts";
import type { Plan } from "./types.ts";
import type { Fn, Options, Written } from "./written.ts";

type Receives = Options & { readonly of?: unknown; readonly where?: Fn };

/** The steps that wait. */
const waiting = (w: Written): object => ({
  receive: (
    id: string,
    input: InputHandle<unknown>,
    { of = null, where, ...o }: Receives = {},
  ) =>
    w.add(id, of, o, (placed) => ({
      receive: input,
      ...placed,
      ...(of === null ? {} : { input: lowered(of) }),
      ...takesOf(w.where(id), where),
    })),
  wait: (
    id: string,
    time: Duration | Whole<string>,
    { input = null, ...o }: Options & { readonly input?: unknown } = {},
  ) => {
    const isLength = typeof time === "string";
    const due = isLength ? { forMs: ms(time) } : { until: lowered(time) };
    return w.add(id, isLength ? input : [time, input], o, (placed) => ({
      wait: due,
      input: lowered(input),
      ...placed,
    }));
  },
});

/** What a plan is written with: each word puts a step down and gives what it will have given. */
export const writing = <In>(w: Written): Plan<In> =>
  ({
    input: refTo("input"),
    ...calling(w),
    ...waiting(w),
    ...several(w),
  }) as unknown as Plan<In>;
