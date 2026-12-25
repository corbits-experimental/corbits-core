import type { WorkflowStep } from "../../lower.ts";
import type { Tool } from "../tool.ts";
import { withoutApprove } from "../uses.ts";
import { placedOf } from "./lowered.ts";
import type { Limits, Placed, Shaped, Where } from "./options.ts";
import type { AnyStep } from "./ref.ts";
import { lowered, readsOf, refTo, stepOf, wonIn, type Won } from "./refs.ts";

export type Options = Placed & Limits & Shaped;
export type Calls = Options & Where;
export type Sends = Options & { readonly subject?: string };
export type Fn = (...given: never[]) => unknown;
interface Equals {
  readonly equals?: readonly { from?: string; literal?: unknown }[];
}

/** The steps of one plan as they are written down, and what does not hold among them. */
export class Written {
  readonly steps: Record<string, WorkflowStep> = {};
  readonly tools = new Map<string, Tool>();
  private readonly optional = new Map<string, WorkflowStep>();
  private readonly at: string;

  constructor(at: string) {
    this.at = at;
  }

  where(id: string): string {
    return `${this.at}: step ${id}`;
  }

  carry(id: string, tool: Tool): void {
    withoutApprove(this.where(id), tool);
    this.tools.set(tool.name, tool);
  }

  add(
    id: string,
    reads: unknown,
    options: Options | undefined,
    make: (placed: object) => object,
  ): never {
    const o = options ?? {};
    this.checkWon(id, reads, o.when);
    this.checkAfter(id, o.after, reads);
    if (this.steps[id]) {
      throw new TypeError(`${this.at}: two steps are named ${id}`);
    }
    const step = make({
      ...(o.after ? { after: this.afterOf(o.after) } : {}),
      ...placedOf(this.where(id), o),
    }) as WorkflowStep;
    this.steps[id] = step;
    if (step.when) this.optional.set(id, step);
    return refTo(`steps.${id}.output`, { id });
  }

  /** The output of a racer is there only where it won: any other step would read another's. */
  checkWon(id: string, reads: unknown, when?: unknown): void {
    const { equals: [asked, value] = [] } = (
      when === undefined ? {} : lowered(when)
    ) as Equals;
    const isLoose = ({ race, winner }: Won): boolean =>
      asked?.from !== `${race}.winner` || value?.literal !== winner;
    const [loose] = [...wonIn(when), ...wonIn(reads).filter((w) => isLoose(w))];
    if (!loose) return;
    const race = loose.race.split(".")[1] ?? "";
    throw new TypeError(
      `${this.at}: ${id} reads what racer ${loose.winner} gave, which is there only where it won: read it in the input of a step with when: is(${race}.winner, "${loose.winner}")`,
    );
  }

  // A step that comes after one that may be skipped comes after what that one came after too: one of them completes, so a skip skips nothing else.
  private afterOf(list: readonly AnyStep[]): string[] {
    const ids = new Set(list.map((one) => stepOf(one)));
    for (const id of ids) {
      const step = this.optional.get(id);
      for (const one of step?.after ?? []) ids.add(one);
      for (const one of readsOf(step?.when)) ids.add(one);
    }
    return [...ids];
  }

  // What a step reads does not count: it runs only where that and one it only comes after completed.
  private checkAfter(
    id: string,
    after: readonly AnyStep[] = [],
    reads: unknown = null,
  ): void {
    const maybe = after.map((a) => stepOf(a)).find((a) => this.optional.has(a));
    if (maybe === undefined) return;
    const read = new Set(readsOf(lowered(reads)));
    const isSure = this.afterOf(after).some(
      (a) => !this.optional.has(a) && !read.has(a),
    );
    if (isSure) return;
    throw new TypeError(
      `${this.at}: ${id} comes after ${maybe}, which may be skipped, and would be skipped with it: read or(${maybe}, null) in its input, or come after a step that always runs too`,
    );
  }
}
