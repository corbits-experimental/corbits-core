import type { StartOptions as Lower } from "@corbits-experimental/core-protocol";
import { ms } from "../json.ts";
import type { StartOptions } from "./types.ts";

/** What a start says, in the words of the packages below. */
export const lowerStart = (
  input: unknown,
  { startWithin, trigger, ...o }: StartOptions,
): Lower => ({
  ...o,
  ...(trigger ? { trigger } : { input }),
  ...(startWithin ? { scheduleToStartMs: ms(startWithin) } : {}),
});
