import type { Carrier } from "../events/positions.ts";
import type { Blobs } from "../ports/blobs.ts";
import type { RunId } from "../shapes/ids.ts";
import { handOffStart, unheldBytes } from "./bytes.ts";
import {
  SPILL_OVER_BYTES,
  spillEvents,
  tooLarge,
  type SpillOptions,
} from "./spill.ts";
import { takingBack } from "./taking-back.ts";

// Why a node does not write an event an operator asked for: it is too large
// for an event, or names bytes the run does not hold.
export interface SpillRefusal {
  readonly code: "too-large" | "blob-not-held";
  readonly message: string;
}

// The blobs of an event a node writes itself, a start or an input, which the
// log or the inbox may still refuse.
export interface Writing {
  // A run's first event as it is stored, with the bytes a child's input names
  // copied from its parent.
  start<E extends Carrier & { data: { trigger: unknown } }>(
    event: E,
  ): Promise<E | SpillRefusal>;
  // An input as it is stored; `room` is kept for its envelope still to come.
  input<E extends Carrier>(input: E, room: number): Promise<E | SpillRefusal>;
  // Deletes what was put for them, once the write was refused.
  takeBack(signal?: AbortSignal): Promise<void>;
}

export function writing(
  node: {
    readonly ports: { readonly blobs?: Blobs | undefined };
    readonly spill?: SpillOptions | undefined;
  },
  runId: RunId,
  signal?: AbortSignal,
): Writing {
  const { spill } = node;
  const puts = node.ports.blobs && takingBack(node.ports.blobs, runId);
  const blobs = puts?.blobs;
  return {
    start: async (event) =>
      stored(
        blobs,
        runId,
        await handOffStart(blobs, runId, event, signal),
        { spill },
        signal,
      ),
    input: (input, room) =>
      stored(blobs, runId, input, { spill, room }, signal),
    takeBack: async (stop) => {
      await puts?.unput(stop);
    },
  };
}

// One event, its bytes listed and its large payloads in the node's blobs, or
// why it is not written.
async function stored<E extends Carrier>(
  blobs: Blobs | undefined,
  runId: RunId,
  event: E,
  { spill, room }: { spill?: SpillOptions | undefined; room?: number },
  signal?: AbortSignal,
): Promise<E | SpillRefusal> {
  const over = blobs && (spill?.over ?? SPILL_OVER_BYTES);
  const large = tooLarge(event, over, room);
  if (large !== undefined) return { code: "too-large", message: large };
  const unheld = await unheldBytes(blobs, runId, [event], signal);
  if (unheld !== undefined) return { code: "blob-not-held", message: unheld };
  if (blobs === undefined) return event;
  const [spilled = event] = await spillEvents(
    blobs,
    runId,
    [event],
    spill,
    signal,
  );
  return spilled;
}
