import {
  comparison,
  lacking,
  required,
  stepField,
  type Selector,
} from "./selectors.ts";
import { afterOnly, selectorsOf, sources } from "./after.ts";
import { routeOf, type Steps } from "./steps.ts";

// Which steps are sure to have completed once a run completes, worked out
// from the definition alone, so a workflow's `output` is refused when it
// may read a value that is not there. A step
// whose own reads may be missing is skipped as the run goes, and recorded,
// unless no run can run it at all, which is refused.

// One thing true whenever a step starts or completed: a path a `when`
// compared with a literal (key `=<path>`), or how a step settled (key
// `#<step>`). `via` is the step it was read through, if any.
interface Fact {
  readonly value: string;
  readonly why: string;
  readonly via?: string;
}

interface Held {
  readonly facts: ReadonlyMap<string, Fact>;
  // Two facts that cannot both hold; `own` when they first met here.
  readonly clash?: string;
  readonly own?: boolean;
}

const PLAIN = new Set(["string", "number", "boolean"]);

// The fact a `when` states, if it compares one path with a plain literal
// (a bare `from` reads true); any other `when` states nothing.
function whenFact(id: string, when: Selector): [string, Fact] | undefined {
  const [path, literal] =
    "from" in when ? [when.from, true] : (comparison(when) ?? []);
  if (path === undefined) return undefined;
  if (literal !== null && !PLAIN.has(typeof literal)) return undefined;
  const value = JSON.stringify(literal);
  const why = `${id} runs only when ${path} is ${value}`;
  return [`=${path}`, { value, why }];
}

const fact = (value: string, why: string, via?: string): Fact =>
  via === undefined ? { value, why } : { value, why, via };

function cached<A extends unknown[], T>(
  of: (...args: A) => T,
): (...args: A) => T {
  const found = new Map<string, T>();
  return (...args) => {
    const key = args.join(" ");
    if (!found.has(key)) found.set(key, of(...args));
    return found.get(key) as T;
  };
}

// Asked only of steps that wait on each other in no cycle.
export class Presence {
  readonly #steps: Steps;

  constructor(steps: Steps) {
    this.#steps = steps;
  }

  // The first step, in the workflow's order, that no run can run for a
  // reason of its own (a step after it is refused with it), and why.
  cannotRun(): [id: string, why: string] | undefined {
    for (const id of Object.keys(this.#steps)) {
      const { clash, own } = this.#holds(id, true);
      if (clash !== undefined && own === true) return [id, clash];
    }
    return undefined;
  }

  // What holds whenever `id` started, and, when `completed`, its own
  // `when` too. A step that failed passes on only what held as it
  // started, since a `when` that reads neither true nor false fails it,
  // and the failure routes. A `firstOf` adds nothing; the steps it only
  // comes after add what each of them would.
  readonly #holds = cached((id: string, completed: boolean): Held => {
    const step = this.#steps[id];
    const facts = new Map<string, Fact>();
    let found: Pick<Held, "clash" | "own"> = {};
    const add = (name: string, next: Fact): void => {
      const had = facts.get(name);
      if (!had) facts.set(name, next);
      if (!had || had.value === next.value || found.clash !== undefined) {
        return;
      }
      const apart = had.via !== undefined && next.via !== undefined;
      const hint = apart && had.via !== next.via;
      const fix = hint
        ? "; read steps that exclude each other through firstOf"
        : "";
      found = { clash: `${had.why}, and ${next.why}${fix}`, own: true };
    };
    const merge = (from: Held, via?: string): void => {
      if (found.clash === undefined && from.clash !== undefined) {
        found = { clash: from.clash };
      }
      for (const [name, f] of from.facts) add(name, fact(f.value, f.why, via));
    };
    const own = step?.when && completed ? whenFact(id, step.when) : undefined;
    if (own) add(...own);
    const reads = step ? selectorsOf(step).flatMap((s) => required(s)) : [];
    for (const path of reads) {
      const [other, field] = stepField(path) ?? [];
      if (other === undefined) continue;
      merge(this.#holds(other, field === "output"), other);
      const has = `${id} reads ${path}, which ${other} has only once it`;
      if (field === "output")
        add(`#${other}`, fact("completed", `${has} completed`, other));
      if (field === "error")
        add(`#${other}`, fact("failed", `${has} failed`, other));
    }
    // A handler of one step's failure holds what held as that step started.
    const [source, ...more] = sources(this.#steps, id);
    if (source !== undefined && more.length === 0) {
      merge(this.#holds(source, false));
      add(`#${source}`, fact("failed", `${id} handles ${source}'s failure`));
    }
    for (const [name, f] of this.#shared(id)) add(name, fact(f.value, f.why));
    return { facts, ...found };
  });

  // The facts every step `id` only comes after agrees on, each taken as
  // completed, or as started when it routes here.
  #shared(id: string): [string, Fact][] {
    const ways = (this.#steps[id] ? afterOnly(this.#steps[id]) : []).map(
      (dep) => {
        const routes = routeOf(this.#steps[dep]) === id;
        const way = new Map(this.#holds(dep, !routes).facts);
        const why = `${id} runs only once ${dep} completed`;
        if (!routes) way.set(`#${dep}`, fact("completed", why));
        return way;
      },
    );
    const [head, ...rest] = ways;
    return [...(head ?? [])].filter(([name, f]) =>
      rest.every((way) => way.get(name)?.value === f.value),
    );
  }

  // A step every completed run completed: it has no `when`, no
  // `onFailure` (a step with `compensate` that failed failed the run),
  // nothing routes to it, and what it reads is so too, as is one step at
  // least of those it only comes after, none of which is lost to a failure.
  readonly #always = cached((id: string): boolean => {
    const step = this.#steps[id];
    if (!step || step.when !== undefined || step.onFailure !== undefined) {
      return false;
    }
    if (sources(this.#steps, id).length > 0) return false;
    const only = afterOnly(step);
    return (
      selectorsOf(step).every(
        (s) => absent(s, { has: this.#always }).length === 0,
      ) &&
      (only.length === 0 || only.some((dep) => this.#always(dep))) &&
      only.every((dep) => this.#kept(dep))
    );
  });

  // Whether no completed run loses `id` to a failure (`lost` in schedule.ts):
  // it hands its own to no other step, and no step it waits on was lost, for
  // one skipped by a lost step is lost too.
  readonly #kept = cached(
    (id: string): boolean =>
      this.#steps[id]?.onFailure === undefined && this.#keeps(id),
  );

  // A step it handles the failure of either failed, and it ran, or was itself
  // left out by what that waits on.
  readonly #keeps = cached(
    (id: string): boolean =>
      (this.#steps[id]?.after ?? []).every((dep) => this.#kept(dep)) &&
      sources(this.#steps, id).every((source) => this.#keeps(source)),
  );

  // A step that runs only once a step with `compensate` failed: the run it
  // runs in ends failed, so no completed run ends with it.
  #compensates(id: string): boolean {
    return [...this.#holds(id, true).facts].some(
      ([name, f]) =>
        name.startsWith("#") &&
        f.value === "failed" &&
        this.#steps[name.slice(1)]?.compensate !== undefined,
    );
  }

  // What has completed once `id` has: itself, and every step whose
  // completion holds then.
  #sure(id: string): ReadonlySet<string> {
    const sure = new Set([id]);
    for (const [name, f] of this.#holds(id, true).facts) {
      if (name.startsWith("#") && f.value === "completed") {
        sure.add(name.slice(1));
      }
    }
    return sure;
  }

  // A run that completes has completed every step that always completes,
  // and, unless all were left out, which fails the run when its output
  // reads them, one of its last steps (those no step comes after).
  outputWays(): [how: string, done: ReadonlySet<string>][] {
    const ids = Object.keys(this.#steps);
    const named = new Set(ids.flatMap((id) => this.#steps[id]?.after ?? []));
    const all = ids.filter((id) => this.#always(id));
    return ids
      .filter((id) => !named.has(id) && !this.#compensates(id))
      .map((last) => [
        `${last} completed`,
        new Set([...all, ...this.#sure(last)]),
      ]);
  }
}

// The paths a selector reads that have no value once `done` have
// completed: a step's error is never sure to have one.
export function absent(
  selector: Selector,
  done: Pick<ReadonlySet<string>, "has">,
): string[] {
  return lacking(selector, (id, field) => field !== "error" && done.has(id));
}
