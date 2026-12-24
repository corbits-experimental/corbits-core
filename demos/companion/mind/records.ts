// What the story reads of the hub's records: the mind's run, its children
// and who ran each.
import { join } from "node:path";
import type { Connected } from "@corbits-experimental/core-service";
import { sqlite } from "@corbits-experimental/core/sqlite";
import {
  spawnOrder,
  type Event,
  type EventKind,
} from "@corbits-experimental/core-protocol";
import { bodyChild, type BodyChild } from "./bodies.ts";
import { MIND_RUN } from "./config.ts";

export class Records {
  constructor(private readonly app: Connected) {}

  events(runId = MIND_RUN): Promise<readonly Event[]> {
    return this.app.open(runId).log();
  }

  async children(): Promise<BodyChild[]> {
    const { children } = await this.app.open(MIND_RUN).state();
    return spawnOrder(children).flatMap((c) => bodyChild(c) ?? []);
  }

  // The executor that ended a run: the actor of its last event.
  async executorOf(runId: string): Promise<string | undefined> {
    const events = await this.events(runId);
    return events.findLast((e) => e.actor !== undefined)?.actor?.executorId;
  }

  async status(runId = MIND_RUN): Promise<string> {
    return (await this.app.open(runId).state()).status.status;
  }

  // The first of `find`'s answers that is not undefined, polled until
  // `timeoutMs`.
  until<T>(
    what: string,
    find: () => Promise<T | undefined>,
    timeoutMs = 30_000,
  ): Promise<T> {
    return poll(what, find, Date.now() + timeoutMs);
  }

  // A body child that ended, on `body`, after `since` children, whose
  // payload passes `test`.
  child(
    what: string,
    match: { ref?: string; body?: string; since?: number; status?: string },
    test: (c: BodyChild) => boolean = () => true,
  ): Promise<BodyChild> {
    return this.until(what, async () =>
      (await this.children())
        .slice(match.since ?? 0)
        .find(
          (c) =>
            (match.ref === undefined || c.ref === match.ref) &&
            (match.body === undefined || c.body === match.body) &&
            c.status === (match.status ?? "completed") &&
            test(c),
        ),
    );
  }

  // The first event of `kind` after `after` that passes `test`.
  event<K extends EventKind>(
    what: string,
    kind: K,
    after = 0,
    test: (e: Extract<Event, { kind: K }>) => boolean = () => true,
  ): Promise<Extract<Event, { kind: K }>> {
    const wanted = (e: Event): e is Extract<Event, { kind: K }> =>
      e.kind === kind;
    return this.until(what, async () =>
      (await this.events())
        .filter((e) => wanted(e))
        .find((e) => e.seq > after && test(e)),
    );
  }

  async head(): Promise<number> {
    return (await this.events()).at(-1)?.seq ?? 0;
  }
}

async function poll<T>(
  what: string,
  find: () => Promise<T | undefined>,
  deadline: number,
): Promise<T> {
  const found = await find();
  if (found !== undefined) return found;
  if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
  await Bun.sleep(250);
  return poll(what, find, deadline);
}

// Whether the hub's blob store itself still holds `blob` of `runId`, read
// from the SQLite file the hub keeps under `dataDir`: the hub answers an
// erased blob absent whatever its store holds, so only the store says the
// bytes are gone.
export async function storeHolds(
  dataDir: string,
  runId: string,
  blob: string,
): Promise<boolean> {
  using stores = sqlite(join(dataDir, "hub.db"));
  const [size] = await stores.blobs.stat({ runId, ids: [blob] });
  return size !== undefined;
}

export function check(condition: unknown, claim: string): void {
  if (!condition) throw new Error(`failed: ${claim}`);
  console.log(`    ok  ${claim}`);
}
