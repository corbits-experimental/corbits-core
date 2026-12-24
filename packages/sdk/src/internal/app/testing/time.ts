import type { Schedule } from "@corbits-experimental/core-adapter-kit";
import { runReport } from "@corbits-experimental/core-protocol";
import { ms, type Duration } from "../json.ts";
import { after } from "../run/answers.ts";
import type { Inside } from "../runtime/runtime.ts";

const CALLER = new Set(["message", "input", "signal"]);
// What is at work gets this long to come so far that it waits.
const TURN_MS = 5;
// A node that finds a run held by another looks again after so long: that pause passes beside an open gate too, or nobody would go on.
const NODE_MS = 20;

/** Time stands at a start and moves on by itself only while no run waits on a caller: a retry's pause and a
 * workflow's own wait pass at once, a deadline beside an open gate only by `pass`. */
export class TestTime {
  private now: number;
  private inside: Inside | undefined;
  private due: { readonly at: number; readonly fn: () => void }[] = [];

  constructor(start: string) {
    this.now = Date.parse(start);
  }

  readonly clock = (): Date => new Date(this.now);

  readonly setTimer: Schedule = (fn, wait) => {
    const one = { at: this.now + wait, fn };
    this.due.push(one);
    this.later();
    return () => {
      this.due = this.due.filter((other) => other !== one);
    };
  };

  attach(inside: Inside): void {
    this.inside = inside;
  }

  /** Lets time pass, and all that falls due in it happen in its order. */
  async pass(time: Duration): Promise<void> {
    await this.passTo(this.now + ms(time));
    await after(TURN_MS);
  }

  private async passTo(until: number): Promise<void> {
    await after(TURN_MS);
    if (this.fire(until)) await this.passTo(until);
    else this.now = Math.max(this.now, until);
  }

  private fire(until: number): boolean {
    const [first] = this.due.toSorted((a, b) => a.at - b.at);
    if (!first || first.at > until) return false;
    this.due = this.due.filter((other) => other !== first);
    this.now = Math.max(this.now, first.at);
    first.fn();
    return true;
  }

  private later(): void {
    setTimeout(() => void this.pump(), 2);
  }

  private async pump(): Promise<void> {
    if (this.due.length === 0 || !this.inside) return;
    const gates = await this.inside.local.gates();
    const isWaiting = gates.length > 0 || (await this.isCalling());
    this.fire(isWaiting ? this.now + NODE_MS : Infinity);
    if (this.due.length > 0) this.later();
  }

  // Whether a run waits on what only its caller can send.
  private async isCalling(): Promise<boolean> {
    if (!this.inside) return false;
    const { local, node } = this.inside;
    const states = await Promise.all(
      node.definitions.runs.map((id) => local.state(id)),
    );
    return states.some((s) => CALLER.has(runReport(s).waitingOn ?? ""));
  }
}
