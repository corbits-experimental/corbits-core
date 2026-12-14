import {
  createBlobsMemory,
  withErasure,
} from "@corbits-experimental/core-protocol";
import {
  allowAll,
  createAccessStatic,
} from "@corbits-experimental/core-adapter-access-static";
import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import {
  createInferenceScripted,
  type ScriptedReply,
} from "@corbits-experimental/core-adapter-inference-scripted";
import type {
  DirectorTools,
  OnDelta,
  Tool,
} from "@corbits-experimental/core-adapter-kit";
import { createLeaseMemory } from "@corbits-experimental/core-adapter-lease-memory";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import { createMessagingMemory } from "@corbits-experimental/core-adapter-messaging-memory";
import type {
  CheckedPorts,
  DrivenPortName,
  ModulePorts,
  PortContext,
  Ports,
  Tools,
} from "@corbits-experimental/core-protocol";
import { sealed } from "./sealed.ts";

// The ports the runtime is a node over: the whole log store, lease, inbox
// and blob store, of which its executor calls its own operations, and any
// of the ports it drives with intents.
export type LocalPorts = Pick<Ports, "logStore" | "lease" | "inbox" | "blobs"> &
  Partial<Pick<Ports, DrivenPortName>> &
  ModulePorts;

export interface PortOptions<
  P extends Partial<LocalPorts> = Partial<LocalPorts>,
> {
  // Any port given here replaces the default: a persistent log store, lease
  // and inbox (runs then outlive the runtime), a real model, other tools.
  // A module's adapter goes under the module's name.
  readonly ports?: P & CheckedPorts<P>;
  // What the default, scripted, inference adapter replies, in order.
  readonly script?: readonly ScriptedReply[];
  // Hears each text, thinking and tool-call block of the default adapter's
  // replies.
  readonly onDelta?: OnDelta;
  // Tools beside those the directors carry, winning by name, for the default
  // tools and isolation adapters.
  readonly tools?: readonly Tool[];
  // What the default secrets adapter holds: each credential's value by its
  // handle, for any agent.
  readonly secrets?: Readonly<Record<string, string>>;
}

// A given tools port joined with the handlers the calling run's director
// carries, so an agent's own `defineTool` still runs beside the port's
// tools: a call to a carried tool runs its handler, any other goes to the
// port, and `list` lists both, a carried tool winning by name.
function joined(port: Tools, served: () => DirectorTools): Tools {
  const carried = (context: PortContext) => served().of(context.directorRef);
  return {
    async list(input, context, signal) {
      const [theirs, ours] = await Promise.all([
        port.list(input, context, signal),
        served().port.list(input, context, signal),
      ]);
      if (!theirs.ok) return theirs;
      if (!ours.ok) return ours;
      const names = new Set(carried(context).map((tool) => tool.name));
      const rest = theirs.output.tools.filter((tool) => !names.has(tool.name));
      return { ok: true, output: { tools: [...ours.output.tools, ...rest] } };
    },
    run: (input, context, signal) =>
      carried(context).some((tool) => tool.name === input.call.name)
        ? served().port.run(input, context, signal)
        : port.run(input, context, signal),
  };
}

// The default tools port: each call's own run's director's tools.
function scoped(served: () => DirectorTools): Tools {
  return {
    list: (input, context, signal) =>
      served().port.list(input, context, signal),
    run: (input, context, signal) => served().port.run(input, context, signal),
  };
}

// Memory stores, and defaults for every driven port an SDK director uses.
// Blobs in memory go only beside a log in memory: beside a log that
// outlives the process they would lose its content.
// `script`, `onDelta`, `tools` and `secrets` configure the defaults, so
// beside the port they would configure they are a mistake, refused rather
// than ignored. `served` reads the tools the default tools and isolation
// adapters run, which grow as directors start.
export function wirePorts(
  options: PortOptions,
  served: () => DirectorTools,
): LocalPorts {
  const given = options.ports ?? {};
  const configures = [
    ["script", "inference"],
    ["onDelta", "inference"],
    ["tools", "tools"],
    ["secrets", "secrets"],
  ] as const;
  for (const [option, port] of configures) {
    if (options[option] && given[port]) {
      throw new Error(`give ${option} or ports.${port}, not both`);
    }
  }
  const tools = (context: PortContext) => served().of(context.directorRef);
  const logStore = given.logStore ?? createLogStoreMemory();
  return {
    // A module's adapter, given under its name, as given.
    ...given,
    ...sealed(given, tools, options.secrets ?? {}),
    inference:
      given.inference ??
      createInferenceScripted({
        script: options.script ?? [],
        ...(options.onDelta ? { onDelta: options.onDelta } : {}),
      }),
    tools: given.tools ? joined(given.tools, served) : scoped(served),
    messaging: given.messaging ?? createMessagingMemory(),
    // A local run asks nobody.
    access: given.access ?? createAccessStatic({ rules: [allowAll] }),
    logStore,
    // Read through the run's records, so an erased blob reads absent
    // before it is deleted.
    blobs: withErasure(given.blobs ?? createBlobsMemory(), logStore),
    lease: given.lease ?? createLeaseMemory(),
    inbox: given.inbox ?? createInboxMemory(),
  };
}
