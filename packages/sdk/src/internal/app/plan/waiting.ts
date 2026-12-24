import { receive, wait } from "../../lower.ts";
import type { InputHandle } from "@corbits-experimental/core-protocol";
import { ms, type Duration } from "../json.ts";
import { pure } from "../shape.ts";
import type { Whole } from "./ref.ts";
import { lowered } from "./refs.ts";
import type { Fn, Options, Written } from "./written.ts";

type Receives = Options & { readonly of?: unknown; readonly where?: Fn };

/** The steps that wait. */
export const waiting = (w: Written): object => ({
  receive: (
    id: string,
    input: InputHandle<unknown>,
    { of = null, where, ...o }: Receives = {},
  ) =>
    w.add(id, of, o, (placed) =>
      receive(input, {
        ...placed,
        ...(of === null ? {} : { input: lowered(of) }),
        ...(where
          ? { where: pure(`${w.where(id)}: where`, where) as never }
          : {}),
      }),
    ),
  wait: (
    id: string,
    time: Duration | Whole<string>,
    { input = null, ...o }: Options & { readonly input?: unknown } = {},
  ) => {
    const isLength = typeof time === "string";
    const due = isLength ? { forMs: ms(time) } : { until: lowered(time) };
    return w.add(id, isLength ? input : [time, input], o, (placed) =>
      wait({ ...due, input: lowered(input), ...placed }),
    );
  },
});
