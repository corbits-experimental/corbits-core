import type { AppendList } from "../projections/append-list.ts";
import type { RunState } from "../projections/run-state.ts";

// Where a fold that holds modules keeps their states: beside the kernel's
// views, under a key no kernel code reads and no JSON form of a state
// carries. The kernel fold never writes it; `applyDecision` carries it
// through, since a kernel decision changes no module's state.
const SLOTS: unique symbol = Symbol("intx.modules");

// An input of the module as the run took it: its local name, its id, who
// sent it when the node said, its data and its seq. Kept so a step that
// starts after it arrived still finds it (`receive` in the SDK), and what
// an input handle's `read(cause)` returns.
export interface Received<T = unknown> {
  readonly name: string;
  readonly inputId: string;
  readonly principal?: string;
  readonly data: T;
  readonly seq: number;
}

// The `Received` of an input wrapper the run took at `seq`, `principal` only
// when the node said who sent it.
export function receivedInput(
  name: string,
  input: {
    readonly inputId: string;
    readonly principal?: string;
    readonly data: unknown;
  },
  seq: number,
): Received {
  const { inputId, principal, data } = input;
  return principal === undefined
    ? { name, inputId, data, seq }
    : { name, inputId, principal, data, seq };
}

// `unread`: the first version the log declares of the module that the
// module held does not read; its state then stays its initial one and
// nothing it received is kept.
// `absent`: an event of the module holds a value whose blob the reader
// could not get; its state likewise stays its initial
// one.
export interface ModuleSlot {
  readonly state: unknown;
  readonly received: AppendList<Received>;
  readonly unread?: number;
  readonly absent?: true;
}

export type ModuleSlots = Readonly<Record<string, ModuleSlot>>;

type Holder = RunState & { readonly [SLOTS]?: ModuleSlots };

export function slotsOf(state: RunState): ModuleSlots | undefined {
  return (state as Holder)[SLOTS];
}

export function withSlots(state: RunState, slots: ModuleSlots): RunState {
  const held: Holder = { ...state, [SLOTS]: slots };
  return held;
}

// `to` with the module states `from` holds, if any.
export function carrySlots(from: RunState, to: RunState): RunState {
  const slots = slotsOf(from);
  return slots === undefined ? to : withSlots(to, slots);
}

export function moduleStateOf<S>(
  state: RunState,
  module: { readonly name: string; readonly state: { init(): S } },
): S {
  const slot = slotsOf(state)?.[module.name];
  return slot === undefined ? module.state.init() : (slot.state as S);
}

export function receivedOf(
  state: RunState,
  module: { readonly name: string },
): readonly Received[] {
  return slotsOf(state)?.[module.name]?.received.items() ?? [];
}
