import { createStoresMemory, type Stores } from "../../local/stores.ts";
import { assemble } from "../../local/assemble.ts";
import type { Operator } from "../../local/face.ts";
import { localRuntime } from "../../local/runtime.ts";
import { replaying } from "../typed.ts";
import { nodeOf, type Node } from "../node/serve.ts";
import { runsOf } from "../run/runs.ts";
import type { Runs } from "../run/face.ts";
import { localDoor } from "./door.ts";
import type { Adapters, RuntimeOptions } from "./options.ts";

export interface Runtime extends Runs, AsyncDisposable {
  /** The runtime underneath, for what only an operator does: erase or fork a run. */
  readonly operator: Operator;
}
/** What a test holds of a runtime: whether time moves, and whether runs are at work. */
export interface Inside {
  readonly local: Operator;
  readonly node: Node;
}

/** The four stores in memory: they end with the process. */
export const memory = (): Stores => createStoresMemory();

/** A runtime, and `othersRest` for one where nobody but its own program can move a run. */
export function assembled(
  options: RuntimeOptions,
  othersRest?: (inside: Inside) => () => Promise<boolean>,
): { readonly made: Runtime; readonly inside: Inside } {
  const { clock, adapters, tools = [] } = options;
  const { stores = createStoresMemory(clock ? { clock } : {}) } = options;
  const node = nodeOf(options, tools, replaying);
  const under = assemble({ ...options, stores }, node);
  const { operator: local, stateOf } = localRuntime(under, node);
  const isClosed = (): boolean => under.node.isClosed;
  const inside = { local, node };
  const { ids: newId } = under;
  const door = localDoor({ local, stateOf, node, stores, newId, isClosed });
  const runs = runsOf(
    othersRest ? { ...door, othersRest: othersRest(inside) } : door,
  );
  const made: Runtime = {
    ...runs,
    operator: local,
    [Symbol.asyncDispose]: async () => {
      if (!adapters?.tools) node.settleRules();
      await local[Symbol.asyncDispose]();
    },
  };
  return { made, inside };
}

export const runtime = <A extends Adapters = Adapters>(
  options: RuntimeOptions<A> = {},
): Runtime => assembled(options).made;
