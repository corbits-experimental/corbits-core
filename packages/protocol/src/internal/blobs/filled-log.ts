import { erasedBy } from "./erased.ts";
import type { Blobs } from "../ports/blobs.ts";
import type { LogStore } from "../ports/log-store.ts";
import { fillEvents } from "./spill.ts";

// A store as a reader sees it, which nothing appends through.
export type LogReader = Pick<LogStore, "read" | "head" | "listRuns">;

// `logStore` read with the values its runs' blobs hold put back; with no
// blob store, as it is. A value an erasure record covers reads absent
// whatever the blobs hold: a record follows what it
// covers, so a read that stops short of the head reads the rest for
// records. What it reads is not what a chain covers, so it is given only
// what reads: an executor's store, which lists nothing, or a node's reader.
export function filledLog<L extends Pick<LogStore, "read" | "head">>(
  logStore: L,
  blobs?: Pick<Blobs, "get">,
): Omit<L, "append"> {
  if (blobs === undefined) return logStore;
  const read: LogStore["read"] = async (req, signal) => {
    const stored = await logStore.read(req, signal);
    const { runId } = req;
    const last = stored.at(-1)?.seq;
    const whole = req.limit === undefined && req.maxBytes === undefined;
    const rest =
      whole || last === undefined || !stored.some((e) => e.blobs)
        ? []
        : await logStore.read({ runId, fromSeq: last + 1 }, signal);
    const erased = erasedBy([...stored, ...rest]);
    return (await fillEvents(blobs, runId, stored, signal, erased)).events;
  };
  return { ...logStore, read };
}
