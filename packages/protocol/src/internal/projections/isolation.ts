import type { OutcomeEvent } from "../events/intents.ts";
import type { AnyIntentEvent } from "../events/schema.ts";
import type { SidecarId } from "../shapes/ids.ts";
import { list, type Cell, type Reducer } from "./projection.ts";

// `live` from its start until a stop is asked for (`stopped`; a stop is
// idempotent and re-issued on recovery, so asked is as good as done) or a
// delivery or call finds it gone (`lost`).
export type SidecarStatus = "live" | "stopped" | "lost";

export interface SidecarView {
  readonly sidecarId: SidecarId;
  readonly publicKey: string;
  // What the sidecar holds: the hash of the envelope delivered under each
  // name, the latest delivery winning.
  readonly delivered: Readonly<Record<string, string>>;
  readonly status: SidecarStatus;
}

// Every sidecar the run started, in the order started.
export type IsolationView = readonly SidecarView[];

type IsolationCell = Cell<IsolationView, SidecarView[]>;

// A delivery or call that finds no sidecar: it died, or the adapter that
// held it is gone.
const GONE: ReadonlySet<string | undefined> = new Set([
  "sidecar-lost",
  "not-found",
]);

function patch(
  cell: IsolationCell,
  sidecarId: SidecarId,
  change: (sidecar: SidecarView) => Partial<SidecarView> | false,
): void {
  const index = cell.view.findIndex((s) => s.sidecarId === sidecarId);
  const sidecar = cell.view[index];
  if (!sidecar) return;
  const changed = change(sidecar);
  if (changed) cell.edit()[index] = { ...sidecar, ...changed };
}

// What a delivery or call to a sidecar says of it: what it now holds, or
// that it is gone.
function answered(
  cell: IsolationCell,
  event: OutcomeEvent<"isolation", "deliver" | "call">,
  intent: AnyIntentEvent,
): void {
  if (
    intent.kind !== "intent.isolation.deliver" &&
    intent.kind !== "intent.isolation.call"
  ) {
    return;
  }
  const { input } = intent.data;
  const { result } = event.data;
  patch(cell, input.sidecarId, (sidecar) => {
    if (!result.ok) {
      const gone = sidecar.status === "live" && GONE.has(result.error.code);
      return gone && { status: "lost" };
    }
    if (!("name" in input) || !("envelopeHash" in result.output)) return false;
    const { envelopeHash } = result.output;
    return { delivered: { ...sidecar.delivered, [input.name]: envelopeHash } };
  });
}

export const isolation: Reducer<IsolationView, SidecarView[]> = {
  init: () => [],
  copy: list,
  step: (cell, event, intent) => {
    if (event.kind === "outcome.isolation.start") {
      const { result } = event.data;
      if (!result.ok) return;
      const { sidecarId, publicKey } = result.output;
      cell.edit().push({ sidecarId, publicKey, delivered: {}, status: "live" });
    } else if (event.kind === "intent.isolation.stop") {
      patch(
        cell,
        event.data.input.sidecarId,
        (sidecar) => sidecar.status === "live" && { status: "stopped" },
      );
    } else if (
      (event.kind === "outcome.isolation.deliver" ||
        event.kind === "outcome.isolation.call") &&
      intent
    ) {
      answered(cell, event, intent);
    }
  },
};
