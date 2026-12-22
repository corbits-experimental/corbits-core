import { checkFormat } from "../events/envelope.ts";
import type { Event } from "../events/schema.ts";
import { IdSet } from "./id-set.ts";
import { Cell, type Projection, type Reducer } from "./projection.ts";
import type { InFlightView } from "./in-flight.ts";
import { VIEW_NAMES, VIEWS, type Views } from "./views.ts";

// What Director.decide receives. `head`, `inputIds` and `intentIds` live here,
// not in a projection of their own, because only the transition rules read
// them: the sequence advances by one, and an input or intent id is used at
// most once in a run.
export interface RunState extends Views {
  readonly head: number;
  readonly inputIds: IdSet;
  readonly intentIds: IdSet;
}

// Each view and its reducer agree by key; the fold handles them alike.
const TYPED: { readonly [K in keyof Views]: Reducer<Views[K], Views[K]> } =
  VIEWS;
const REDUCERS = TYPED as unknown as Readonly<
  Record<keyof Views, Reducer<unknown, unknown>>
>;

function init(): RunState {
  const views = Object.fromEntries(
    VIEW_NAMES.map((key) => [key, VIEWS[key].init()]),
  ) as unknown as Views;
  return {
    head: 0,
    inputIds: IdSet.empty(),
    intentIds: IdSet.empty(),
    ...views,
  };
}

// One pass over `events` from `from`: every view is a cell copied at most
// once, so the fold is linear in the events and `from` is left as it was.
// Throws `UnsupportedFormat` at the first event of a format it does not
// know.
function fold(events: readonly Event[], from: RunState = init()): RunState {
  if (events.length === 0) return from;
  const cells = VIEW_NAMES.map((key) => {
    const { copy } = REDUCERS[key];
    return [key, new Cell(from[key] as unknown, copy)] as const;
  });
  let { inputIds, intentIds } = from;
  let head = from.head;
  const flying = cells.find(([key]) => key === "inFlight")?.[1] as
    Cell<InFlightView, InFlightView> | undefined;
  for (const event of events) {
    // A reader computes no state from a format it does not know
    //.
    checkFormat(event);
    head = event.seq;
    // Only input events carry an `inputId`; a refusal's names an input the
    // run did not take, so it spends no id.
    if (
      "inputId" in event.data &&
      event.data.inputId !== undefined &&
      event.kind !== "input.refused"
    ) {
      inputIds = inputIds.with(event.data.inputId);
    }
    if (event.kind.startsWith("intent.") && "intentId" in event.data) {
      intentIds = intentIds.with(event.data.intentId);
    }
    // Read before the in-flight view lets it go.
    const answers =
      event.kind.startsWith("outcome.") && "intentId" in event.data
        ? event.data.intentId
        : undefined;
    const intent =
      answers === undefined
        ? undefined
        : flying?.view.find((i) => i.data.intentId === answers);
    for (const [key, cell] of cells) REDUCERS[key].step(cell, event, intent);
  }
  const views = Object.fromEntries(
    cells.map(([key, cell]) => [key, cell.view]),
  ) as unknown as Views;
  return {
    head,
    inputIds,
    intentIds,
    ...views,
  };
}

export const runState: Projection<RunState> = {
  init,
  reduce: (state, event) => fold([event], state),
  fold,
};
