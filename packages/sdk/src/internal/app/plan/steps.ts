import { calling } from "./calling.ts";
import { refTo } from "./refs.ts";
import { several } from "./several.ts";
import type { Plan } from "./types.ts";
import { waiting } from "./waiting.ts";
import type { Written } from "./written.ts";

/** What a plan is written with: each word puts a step down and gives what it will have given. */
export const writing = <In>(w: Written): Plan<In> =>
  ({
    input: refTo("input"),
    ...calling(w),
    ...waiting(w),
    ...several(w),
  }) as unknown as Plan<In>;
