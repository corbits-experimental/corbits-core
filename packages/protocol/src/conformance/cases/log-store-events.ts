import type { NewEvent, NewInput } from "../../internal/events/schema.ts";
import { type RunId } from "../../internal/shapes/ids.ts";
import type {
  AppendResult,
  ListRunsRequest,
  LogStore,
} from "../../internal/ports/log-store.ts";
import { fresh, live } from "./support.ts";

function actor(lease: number): NewEvent["actor"] {
  return { executorId: "conformance", lease };
}

// The executor assigns `at`; distinct values show the store keeps each.
function at(i: number): string {
  return new Date(Date.UTC(2026, 10, 24, 10, 0, i)).toISOString();
}

// A signal input under fresh ids, carrying `payload`.
export function signal(payload: unknown = null): NewInput {
  return {
    kind: "input.signal",
    data: {
      inputId: fresh("input"),
      signalName: "conformance",
      signalId: fresh("signal"),
      payload,
    },
  };
}

export function batch(runId: RunId, lease: number, size: number): NewEvent[] {
  return Array.from({ length: size }, (_, i) => ({
    v: 1 as const,
    runId,
    id: fresh("ev"),
    at: at(i),
    actor: actor(lease),
    kind: "checkpoint",
    data: { message: `event ${String(i)}` },
  }));
}

// `expectedSeq` undefined sends none, as a fencing append may.
export function append(
  store: Pick<LogStore, "append">,
  runId: RunId,
  expectedSeq: number | undefined,
  lease: number,
  events: NewEvent[],
): Promise<AppendResult> {
  const seq = expectedSeq === undefined ? {} : { expectedSeq };
  return store.append({ runId, ...seq, lease, events }, live());
}

// Every page from `cursor` on, as a reader that keeps asking reads them:
// the runs listed, in order, and the cursor to ask with next.
export async function follow(
  store: LogStore,
  req: Omit<ListRunsRequest, "cursor">,
  cursor?: string,
): Promise<{ runIds: string[]; cursor?: string }> {
  const after = cursor === undefined ? {} : { cursor };
  const page = await store.listRuns({ limit: 2, ...req, ...after }, live());
  if (page.runIds.length === 0) return { runIds: [], ...after };
  if (page.cursor === undefined) {
    throw new Error("a non-empty page of listRuns carries no cursor");
  }
  const rest = await follow(store, req, page.cursor);
  return { ...rest, runIds: [...page.runIds, ...rest.runIds] };
}
