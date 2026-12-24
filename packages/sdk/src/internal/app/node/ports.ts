import {
  allowAll,
  createAccessStatic,
} from "@corbits-experimental/core-adapter-access-static";
import {
  createToolsFromHandlers,
  type OnDelta,
  type Tool as Handled,
} from "@corbits-experimental/core-adapter-kit";
import type {
  Access,
  Inference,
  Tools,
} from "@corbits-experimental/core-protocol";
import type { NodeOptions } from "./options.ts";
import { modelsOf } from "./models.ts";
import { toolsOf, type Serving } from "../serving.ts";

const PREFIX = "tool:";
type CycleOf = (runId: string) => Serving | undefined;

/** The tools a run may call that have code here: those given to the node, then its own definition's. */
export function handledBy(cycle: Serving | undefined): Handled[] {
  const found = new Map<string, Handled>();
  for (const t of cycle ? toolsOf(cycle) : []) {
    const { name, handler } = t;
    if (name !== undefined && handler && !found.has(name)) {
      found.set(name, t as Handled);
    }
  }
  return [...found.values()];
}

/** Runs each call with the code of the run's own definition; what that does not hold goes to the port that is given. */
function toolsPort(
  cycleOf: CycleOf,
  given: Tools | undefined,
  listed: (names: readonly string[]) => void,
): Tools {
  const own = (runId: string): Tools =>
    createToolsFromHandlers({ tools: handledBy(cycleOf(runId)) });
  return {
    run: (input, context, signal) => {
      const mine = handledBy(cycleOf(context.runId));
      const isMine = mine.some((t) => t.name === input.call.name);
      const port = isMine || !given ? own(context.runId) : given;
      return port.run(input, context, signal);
    },
    list: async (input, context, signal) => {
      const ours = await own(context.runId).list(input, context, signal);
      if (!given || !ours.ok) return ours;
      const theirs = await given.list(input, context, signal);
      if (!theirs.ok) return theirs;
      const names = new Set(ours.output.tools.map((t) => t.name));
      const rest = theirs.output.tools.filter((t) => !names.has(t.name));
      listed(rest.map((t) => t.name));
      return { ok: true, output: { tools: [...ours.output.tools, ...rest] } };
    },
  };
}

const everything = createAccessStatic({ rules: [allowAll] });

/** Asks the port that is given, and beside it the `approve` of the run's own tool; the stricter of the two stands. */
function accessPort(cycleOf: CycleOf, given: Access = everything): Access {
  return {
    decide: async (request, context, signal) => {
      const said = await given.decide(request, context, signal);
      const isCall = request.action.startsWith(PREFIX);
      if (!said.ok || said.output.decision !== "allow" || !isCall) return said;
      const cycle = cycleOf(context.runId);
      const name = request.action.slice(PREFIX.length);
      const { arguments: args } = (request.context ?? {}) as {
        arguments?: unknown;
      };
      const reasons = await Promise.all(
        (cycle ? toolsOf(cycle) : [])
          .filter((t) => t.name === name)
          .map((t) => t.asks?.(args, context)),
      );
      const reason = reasons.find((one) => one !== undefined);
      return reason === undefined
        ? said
        : {
            ok: true,
            output: { decision: "ask", reason, request: args },
          };
    },
  };
}

export interface NodePorts {
  readonly access: Access;
  readonly inference: Inference;
  readonly tools: Tools;
}
/** The three ports that answer a run with what its own definition holds. */
export function portsOf(
  cycleOf: CycleOf,
  { adapters, access, inference }: NodeOptions,
  onDelta: OnDelta,
  listed: (names: readonly string[]) => void,
): NodePorts {
  const given =
    typeof inference === "function" ? inference(onDelta) : inference;
  return {
    access: accessPort(cycleOf, access),
    inference: given ?? modelsOf(cycleOf, onDelta),
    tools: toolsPort(cycleOf, adapters?.tools as Tools | undefined, listed),
  };
}
