import { absentValues } from "../events/positions.ts";
import type { PortResult } from "../events/intents.ts";
import type { Event } from "../events/schema.ts";
import type { Projection } from "../projections/projection.ts";
import { AppendList } from "../projections/append-list.ts";
import { runState, type RunState } from "../projections/run-state.ts";
import { classifyKind } from "../events/kinds.ts";
import type { Module, ModuleEventView } from "./module.ts";
import type { ModuleRef } from "../shapes/module-names.ts";
import {
  receivedInput,
  slotsOf,
  withSlots,
  type ModuleSlot,
  type ModuleSlots,
  type Received,
} from "./slots.ts";

// A module event's payload, unwrapped for its reducer, with the version of
// its module it was written under.
function viewOf(
  event: Event,
  cls: string,
  name: string,
  version: number,
): ModuleEventView {
  const data = event.data as Record<string, unknown>;
  switch (cls) {
    case "decision":
      return { class: "decision", name, version, data: data["data"] };
    case "intent":
      return {
        class: "intent",
        name,
        version,
        intentId: String(data["intentId"]),
        input: data["input"],
      };
    case "outcome":
      return {
        class: "outcome",
        name,
        version,
        intentId: String(data["intentId"]),
        result: data["result"] as PortResult<unknown>,
      };
    default: {
      const principal =
        typeof data["principal"] === "string"
          ? { principal: data["principal"] }
          : {};
      return {
        class: "input",
        name,
        version,
        inputId: String(data["inputId"]),
        ...principal,
        data: data["data"],
      };
    }
  }
}

// Whether `module` reads what its version `version` wrote: its own version, or one it lists in `reads`.
export function readsVersion(module: Module, version: number): boolean {
  return version === module.version || (module.reads ?? []).includes(version);
}

// A `director.resolved` declaring a version a held module does not read
// leaves that module's state absent for the rest of the log: it is exact or
// it is not there. The slot keeps the version, so an
// executor can say which.
function declare(
  slots: ModuleSlots,
  held: ReadonlyMap<string, Module>,
  declared: readonly ModuleRef[],
): ModuleSlots {
  const next: Record<string, ModuleSlot> = { ...slots };
  for (const { name, version } of declared) {
    const module = held.get(name);
    if (!module || readsVersion(module, version)) continue;
    if (next[name]?.unread !== undefined) continue;
    const received = AppendList.empty<Received>();
    next[name] = { state: module.state.init(), received, unread: version };
  }
  return next;
}

function reduceModule(
  slots: ModuleSlots,
  held: ReadonlyMap<string, Module>,
  event: Event,
  kernel: RunState,
): ModuleSlots {
  const of = classifyKind(event.kind);
  if (of.type !== "module") return slots;
  const module = held.get(of.module);
  const declared = kernel.status.modules?.find((r) => r.name === of.module);
  const kept = slots[of.module];
  if (!module || !declared || kept?.unread !== undefined || kept?.absent) {
    return slots;
  }
  // A reducer is never handed a value that is not there: the module's
  // state is exact or absent.
  if (absentValues([event]).length > 0) {
    const received = AppendList.empty<Received>();
    const state = module.state.init();
    return { ...slots, [module.name]: { state, received, absent: true } };
  }
  const slot: ModuleSlot = slots[module.name] ?? {
    state: module.state.init(),
    received: AppendList.empty(),
  };
  const view = viewOf(event, of.class, of.name, declared.version);
  const state = module.state.reduce(slot.state, view, kernel);
  const received =
    view.class === "input"
      ? slot.received.with(receivedInput(view.name, view, event.seq))
      : slot.received;
  return { ...slots, [module.name]: { state, received } };
}

const init = (): RunState => withSlots(runState.init(), {});

// The run's state with every module in `modules` folded beside it. The
// kernel's views are `runState`'s exactly: module code runs only on module
// events, after the kernel has folded them, and writes only its own slot.
export function moduleFold(modules: readonly Module[]): Projection<RunState> {
  const held = new Map(modules.map((m) => [m.name, m]));
  const fold = (events: readonly Event[], from = init()): RunState => {
    let kernel = from;
    let slots = slotsOf(from) ?? {};
    let start = 0;
    for (const [i, event] of events.entries()) {
      if (event.kind === "director.resolved") {
        slots = declare(slots, held, event.data.modules ?? []);
        continue;
      }
      if (classifyKind(event.kind).type !== "module") continue;
      kernel = runState.fold(events.slice(start, i + 1), kernel);
      start = i + 1;
      slots = reduceModule(slots, held, event, kernel);
    }
    kernel = runState.fold(events.slice(start), kernel);
    return withSlots(kernel, slots);
  };
  return { init, reduce: (state, event) => fold([event], state), fold };
}
