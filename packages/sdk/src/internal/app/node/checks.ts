import {
  directorTools,
  type Tool as Handled,
} from "@corbits-experimental/core-adapter-kit";
import type { Isolation, Tools } from "@corbits-experimental/core-protocol";
import { Failed } from "../failed.ts";
import { offersOf, reachOf, versionsOf, type AnyDirector } from "../typed.ts";
import type { Definitions } from "./definitions.ts";
import type { NodeOptions } from "./options.ts";
import { ruleCheck } from "./rules.ts";

export interface Checks {
  /** Says what of a definition could not run here, before a run of it is there. */
  check(d: AnyDirector): void;
  /** Every tool that can come has come. */
  settleRules(): void;
  /** A tools port gave these names. */
  readonly listed: (names: readonly string[]) => void;
}
const offers = (all: Iterable<AnyDirector>): string[] =>
  [...all].flatMap((d) => offersOf(d));

// A sandbox runs its own copy of a tool and cannot see that a person was asked, so its copy refuses every call.
function checkSandbox(d: AnyDirector): void {
  if (!d.isIsolated) return;
  const asks = (d.tools as readonly { name: string; asks?: unknown }[]).find(
    (t) => t.asks !== undefined,
  );
  if (!asks) return;
  throw new Failed({
    code: "asks-in-sandbox",
    message: `agent ${d.ref}: tool ${asks.name} takes approve and would run in a sandbox, where nobody can see that a person was asked: give its rule to the runtime's access`,
  });
}

/** Says what of a definition could not run here, and of a rule that it could never apply. */
export function checksOf(
  definitions: Definitions,
  { adapters, access }: NodeOptions,
  given: readonly Handled[],
  warn: (message: string) => void,
): Checks {
  const rules = ruleCheck(access, warn);
  const held = (): string[] => [
    ...offers(definitions.known),
    ...given.map((t) => t.name),
  ];
  const { tools, isolation } = (adapters ?? {}) as {
    tools?: Tools;
    isolation?: Isolation;
  };
  return {
    check: (d) => {
      for (const one of isolation ? reachOf([d]) : []) checkSandbox(one);
      const [unserved] = directorTools(versionsOf(d), given).unserved;
      if (unserved && !tools && !isolation) {
        throw new Failed({ code: "unserved-tool", message: unserved });
      }
      rules([...held(), ...offers(reachOf([d]))], false);
    },
    listed: (names) => {
      rules([...held(), ...names], false);
    },
    settleRules: () => {
      rules(held(), true);
    },
  };
}
