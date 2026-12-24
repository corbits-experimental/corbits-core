import type { OpenGate } from "@corbits-experimental/core-protocol";
import { Failed } from "../failed.ts";
import { rootOf, type Door } from "./door.ts";
import { later } from "./later.ts";

const FIRST_MS = 20;
const MOST_MS = 15_000;
// Told once, when about two seconds have passed.
const TOLD_MS = FIRST_MS * 128;
interface Entry {
  readonly runId: string;
  readonly gateId: string;
  root?: string | undefined;
}

export const after = (wait: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, wait);
  });

/** The gates answered here whose run has not taken the answer yet: whoever reads such a run waits for it. */
export class Answers {
  private readonly entries = new Set<Entry>();
  constructor(private readonly door: Door) {}

  /** Writes an answer down where the gate has none yet. It is taken before anything is waited for, so of two at one moment one is refused. */
  async give(
    { runId, gateId }: OpenGate,
    write: () => Promise<string | undefined>,
  ): Promise<void> {
    if (this.has({ runId, gateId })) {
      const message = `no open gate ${gateId} on run ${runId}: somebody has answered it already`;
      throw new Failed({ code: "not-found", message }, runId);
    }
    const entry: Entry = { runId, gateId };
    this.entries.add(entry);
    try {
      entry.root = await write();
    } catch (error) {
      this.entries.delete(entry);
      throw error;
    }
    // Forgets it once it is taken, though nobody asks.
    later(async () => {
      try {
        return await this.isTaken(entry);
      } catch {
        this.entries.delete(entry);
        return true;
      }
    });
  }

  has({ runId, gateId }: Pick<OpenGate, "runId" | "gateId">): boolean {
    return [...this.entries].some(
      (one) => one.runId === runId && one.gateId === gateId,
    );
  }

  /** Comes back once every answer given in the tree of this run is taken. */
  async past(id: string): Promise<void> {
    if (this.entries.size === 0) return;
    const root = rootOf(await this.door.state(id));
    const mine = [...this.entries].filter((one) => one.root === root);
    await Promise.all(mine.map((one) => this.until(one, FIRST_MS)));
  }

  private async until(entry: Entry, wait: number): Promise<void> {
    if (await this.isTaken(entry)) return;
    if (wait === TOLD_MS) {
      this.door.warn(
        `run ${entry.runId}: the answer to ${entry.gateId} is written down and nobody has taken it: is a worker that serves it connected?`,
      );
    }
    await after(wait);
    await this.until(entry, Math.min(wait * 2, MOST_MS));
  }

  private async isTaken(entry: Entry): Promise<boolean> {
    if (!this.entries.has(entry)) return true;
    const { runId, gateId } = entry;
    const { gates, status } = await this.door.state(runId);
    const isOpen =
      status.status === "running" && gates.some((g) => g.gateId === gateId);
    if (!isOpen) this.entries.delete(entry);
    return !isOpen;
  }
}
