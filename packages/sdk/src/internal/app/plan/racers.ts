import {
  loop,
  receive,
  run as runStep,
  tool as toolStep,
  wait,
  type WorkflowStep,
} from "../../lower.ts";
import type {
  Director,
  InputHandle,
} from "@corbits-experimental/core-protocol";
import { ms, type Duration } from "../json.ts";
import { pure } from "../shape.ts";
import type { Tool } from "../tool.ts";
import { withoutApprove } from "../uses.ts";
import { limitsOf, roundsOf, type AnyRounds } from "./lowered.ts";
import type { Limits } from "./options.ts";
import type { Racers } from "./types.ts";

type Where = (...given: never[]) => boolean;
const racer = (step: WorkflowStep, tool?: Tool): object => ({
  step,
  ...(tool ? { tool } : {}),
});

export function racersOf(where: string): Racers<unknown> {
  const made = {
    call: (what: Tool, o?: Limits) => {
      withoutApprove(where, what);
      return racer(toolStep(what.name, limitsOf(where, o)), what);
    },
    run: (child: Director, o?: Limits) =>
      racer(runStep(child, limitsOf(where, o))),
    loop: (child: Director, o: AnyRounds) =>
      racer(loop(child, roundsOf(where, o))),
    receive: (
      input: InputHandle<unknown>,
      { where: takes, ...o }: Limits & { where?: Where } = {},
    ) =>
      racer(
        receive(input, {
          ...limitsOf(where, o),
          ...(takes ? { where: pure(`${where}: where`, takes) as never } : {}),
        }),
      ),
    wait: (time: Duration) => racer(wait({ forMs: ms(time) })),
  };
  return made as unknown as Racers<unknown>;
}
