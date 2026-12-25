import { UNSERVED_CODES } from "../shapes/failure-codes.ts";
import { NODE_IDS, type ExecutorId } from "../shapes/ids.ts";
import type { NewEvent } from "../events/schema.ts";
import {
  forbidden,
  notThisExecutor,
  refuse,
  type DoorRefusal,
} from "./door-refusal.ts";

const NO_ERASE =
  "an executor erases nothing: the node records an erasure, which an operator orders with POST /runs/:id/erase";

const NO_UNSERVED =
  "an executor fails no run schedule-to-start-exceeded or unserved-after-start: the node gives those codes to a run whose work no executor took in time";

// The node's failure of a run whose work no executor took: its verdict, which no executor may forge.
const unservedFailure = (event: NewEvent): boolean =>
  event.kind === "run.failed" &&
  UNSERVED_CODES.has(
    (event.data as { readonly error?: { readonly code?: string } }).error
      ?.code ?? "",
  );

// What of the node's seal an event an executor sends carries. Only the
// node links and proves: a proof it kept from an
// executor would vouch for an event its door never admitted, such as one
// replayed from another run whose chain matches up to it.
function sealedFields(event: NewEvent): string | undefined {
  const fields = [
    event.prev === undefined ? undefined : "prev",
    event.proof === undefined ? undefined : "proof",
  ].filter((field) => field !== undefined);
  return fields.length === 0 ? undefined : fields.join(" and ");
}

// Why no executor may send `event` in an append under `lease`, whatever the
// run holds, or undefined.
export function sentRefusal(
  id: ExecutorId,
  lease: number,
  event: NewEvent,
  at: string,
): DoorRefusal | undefined {
  const { kind, actor } = event;
  if (kind === "values.erased") return forbidden(`${at}: ${NO_ERASE}`);
  if (unservedFailure(event)) return forbidden(`${at}: ${NO_UNSERVED}`);
  const sealed = sealedFields(event);
  if (sealed !== undefined) {
    return forbidden(
      `${at} carries ${sealed}: the node seals its logs, so send events without prev or proof`,
    );
  }
  if (actor.executorId !== id) {
    return notThisExecutor(
      `${at} names executor ${actor.executorId}: executor ${id} appends as ${id}`,
    );
  }
  if (event.id.startsWith(NODE_IDS)) {
    return refuse(
      400,
      "bad request",
      `${at} has id ${event.id}: an id beginning ${NODE_IDS} is the node's to mint`,
    );
  }
  return actor.lease === lease
    ? undefined
    : forbidden(
        `${at} names lease ${String(actor.lease)}, and the append lease ${String(lease)}: an event names the lease it is appended under`,
      );
}

// The first refusal `of` gives an event of an append, in the append's order;
// `at` names the event by its place and kind.
export function firstRefusal(
  events: readonly NewEvent[],
  of: (event: NewEvent, at: string) => DoorRefusal | undefined,
): DoorRefusal | undefined {
  for (const [i, event] of events.entries()) {
    const refusal = of(event, `events[${String(i)}] (${event.kind})`);
    if (refusal !== undefined) return refusal;
  }
  return undefined;
}
