import type {
  Director,
  InputHandle,
} from "@corbits-experimental/core-protocol";
import { ms, type Duration } from "../json.ts";
import type { Tool } from "../tool.ts";
import { withoutApprove } from "../uses.ts";
import { limitsOf, roundsOf, takesOf, type AnyRounds } from "./lowered.ts";
import type { Limits } from "./options.ts";
import type { Racers } from "./types.ts";
import type { Fn } from "./written.ts";

export function racersOf(where: string): Racers<unknown> {
  const made = {
    call: (tool: Tool, o?: Limits) => {
      withoutApprove(where, tool);
      return { step: { tool: tool.name, ...limitsOf(where, o) }, tool };
    },
    run: (child: Director, o?: Limits) => ({
      step: { run: child, ...limitsOf(where, o) },
    }),
    loop: (child: Director, o: AnyRounds) => ({
      step: { loop: child, ...roundsOf(where, o) },
    }),
    receive: (
      input: InputHandle<unknown>,
      { where: takes, ...o }: Limits & { where?: Fn } = {},
    ) => ({
      step: {
        receive: input,
        ...limitsOf(where, o),
        ...takesOf(where, takes),
      },
    }),
    wait: (time: Duration) => ({ step: { wait: { forMs: ms(time) } } }),
  };
  return made as unknown as Racers<unknown>;
}
