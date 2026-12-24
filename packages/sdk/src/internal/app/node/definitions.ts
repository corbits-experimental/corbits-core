import {
  isTerminal,
  parentOf,
  type RunState,
} from "@corbits-experimental/core-protocol";
import { Failed } from "../failed.ts";
import { currentOf, reachOf, versionsOf, type AnyDirector } from "../typed.ts";

interface Address {
  readonly ref: string;
  readonly hash: string | undefined;
}
const addressOf = ({ status }: RunState): Address => ({
  ref: status.directorRef ?? "",
  hash: status.directorHash ?? status.startHash,
});
const at =
  ({ ref, hash }: Address) =>
  (d: AnyDirector): boolean =>
    d.ref === ref && d.hash === hash;
const exact = (all: Iterable<AnyDirector>, address: Address): AnyDirector[] =>
  [...all].filter(at(address));

function twice({ ref, hash }: Address, runId?: string): Failed {
  const run = runId === undefined ? "" : `run ${runId} is of ${ref}, and `;
  return new Failed(
    {
      code: "two-definitions",
      message: `${run}two different definitions of ${ref} here have one name and hash (${hash ?? "none"}), so what one of them holds could be used for the other: make it once and use it in both places, or open the run with the definition it is of`,
    },
    runId,
  );
}

/** The one of `all` at this address. Two that are not the same thing are never taken for each other. */
function only(
  all: Iterable<AnyDirector>,
  address: Address,
  runId?: string,
): AnyDirector | undefined {
  const [first, second] = exact(all, address);
  if (second) throw twice(address, runId);
  return first;
}

// Two that one definition starts could not be told apart by it.
function checkSiblings(all: Iterable<AnyDirector>): void {
  for (const { directors = [] } of all) {
    const children = new Set<AnyDirector>(directors);
    for (const d of children) only(children, d);
  }
}

/** Which definition each run is of. What `uses` holds is known for good; a definition that a run was started or opened with is that run's alone, and its children's through it. */
export class Definitions {
  // Those named themselves, with their versions, and those with all they may start.
  private readonly roots: readonly AnyDirector[];
  private readonly reach: ReadonlySet<AnyDirector>;
  private readonly byRun = new Map<string, AnyDirector>();
  // The one last begun or opened of each name: a run that has ended is still read by it.
  private readonly last = new Map<string, AnyDirector>();
  private readonly begun = new Set<string>();

  constructor(
    private readonly uses: readonly AnyDirector[],
    private readonly stateOf: (runId: string) => Promise<RunState>,
    private readonly warn: (key: string, message: string) => void,
  ) {
    this.roots = [...new Set(uses.flatMap((d) => versionsOf(d)))];
    this.reach = reachOf(uses);
    for (const d of this.roots) only(this.roots, d);
    checkSiblings(this.reach);
  }

  /** All that may run here now. */
  get known(): ReadonlySet<AnyDirector> {
    return new Set([...this.reach, ...reachOf(this.byRun.values())]);
  }

  /** What a run began or was opened as. The first said of it stands. */
  bind(runId: string, d: AnyDirector, isBegun = false): void {
    this.last.set(d.ref, d);
    if (this.byRun.has(runId)) return;
    checkSiblings(reachOf([d]));
    this.byRun.set(runId, d);
    if (isBegun) this.begun.add(runId);
  }

  /** Whether the run began here, and so under the very code that is held. */
  began(runId: string): boolean {
    return this.begun.has(runId);
  }

  isBound(runId: string): boolean {
    return this.byRun.has(runId);
  }

  /** The runs under way that were begun or opened here. */
  get runs(): readonly string[] {
    return [...this.byRun.keys()];
  }

  forget(runId: string): void {
    this.byRun.delete(runId);
    this.begun.delete(runId);
  }

  /** A run has started another: that one is of the definition its parent's own holds. */
  spawned(parent: string, child: string, address: Address): void {
    const d = this.byRun.get(parent);
    const held = d && this.childOf(d, address);
    if (held) this.bind(child, held, this.begun.has(parent));
  }

  /** The definition to read a run by, `own` where its caller says so. Reading decides nothing: it binds no run, refuses none and warns of none. */
  async reading(
    runId: string,
    address: Address,
    own = this.byRun.get(runId),
  ): Promise<AnyDirector | undefined> {
    const mine = own?.ref === address.ref ? own : undefined;
    const [said] = mine ? exact(versionsOf(mine), address) : [];
    if (said) return said;
    const [one, other] = exact(this.known, address);
    // Two alike: the one that the run's parent holds.
    if (other) return (await this.readingChild(runId, address)) ?? one;
    return (
      one ??
      exact(reachOf(this.last.values()), address)[0] ??
      mine ??
      this.current(address) ??
      this.last.get(address.ref)
    );
  }

  private async readingChild(
    runId: string,
    address: Address,
  ): Promise<AnyDirector | undefined> {
    const parent = parentOf(await this.stateOf(runId))?.parentRunId;
    if (parent === undefined) return undefined;
    const d = await this.reading(parent, addressOf(await this.stateOf(parent)));
    return d && exact(reachOf(d.directors ?? []), address)[0];
  }

  /** The definition the run is of; undefined where it is a child that nobody here serves. */
  async of(runId: string, address: Address): Promise<AnyDirector | undefined> {
    const own = this.byRun.get(runId);
    const mine = own && this.versionOf(own, address, runId);
    if (mine) return mine;
    const sole = this.byRun.size === 0 ? this.sole(address) : undefined;
    if (sole) return sole;
    const state = await this.stateOf(runId);
    // It does nothing more, so whose it is changes nothing.
    if (isTerminal(state)) {
      return exact(this.known, address)[0] ?? this.current(address);
    }
    const parent = parentOf(state)?.parentRunId;
    const held =
      (parent === undefined ? undefined : await this.child(parent, address)) ??
      only(this.roots, address, runId) ??
      only(this.reach, address, runId) ??
      this.taking(address, runId);
    if (held) this.bind(runId, held);
    if (held || parent !== undefined) return held;
    throw this.notHeld(address, runId);
  }

  private notHeld({ ref, hash }: Address, runId: string): Failed {
    const isOther = [...this.reach].some((d) => d.ref === ref);
    const message =
      isOther && hash !== undefined
        ? `run ${runId} is under ${ref} at ${hash}, which this runtime does not hold: give that version in previous`
        : `run ${runId} is of ${ref}, which this runtime does not hold: name it in uses, or open the run with open(${ref}, id)`;
    return new Failed({ code: "unresolved", message }, runId);
  }

  // Where nobody else can be meant, the log is not read for it: it may be one that this node cannot read.
  private sole(address: Address): AnyDirector | undefined {
    const { ref, hash } = address;
    const [one, other] = [...this.reach].filter(
      (d) => d.ref === ref && (hash === undefined || d.hash === hash),
    );
    if (other) return undefined;
    return hash !== undefined || one === this.current(address)
      ? one
      : undefined;
  }

  private versionOf(
    own: AnyDirector,
    address: Address,
    runId: string,
  ): AnyDirector | undefined {
    if (own.ref !== address.ref) return undefined;
    return (
      only(versionsOf(own), address) ??
      only(this.reach, address) ??
      this.takenBy(own, address, runId)
    );
  }

  private childOf(d: AnyDirector, address: Address): AnyDirector | undefined {
    const children = new Set((d.directors ?? []) as readonly AnyDirector[]);
    const { ref, hash } = address;
    return (
      only(children, address) ??
      only(reachOf(children), address) ??
      [...children].find((one) => one.ref === ref && hash === undefined)
    );
  }

  // Where one alone is at the address nobody else can be meant, and the parent may be a run this node may not read.
  private async child(
    parent: string,
    address: Address,
  ): Promise<AnyDirector | undefined> {
    const [first, second] = exact(this.known, address);
    return second ? await this.through(parent, address) : first;
  }

  private async through(
    parent: string,
    address: Address,
  ): Promise<AnyDirector | undefined> {
    const d = await this.of(parent, addressOf(await this.stateOf(parent)));
    return d && this.childOf(d, address);
  }

  private current({ ref }: Address): AnyDirector | undefined {
    return currentOf(this.uses).find((d) => d.ref === ref);
  }

  // A run whose version is not held is taken over by the one that is current.
  private taking(address: Address, runId: string): AnyDirector | undefined {
    const d = this.current(address);
    return d && this.takenBy(d, address, runId);
  }

  // An agent goes on from its conversation, whatever it now says. A workflow may do other steps than the run has done, so that is told, unless it says that it takes that version over.
  private takenBy(
    d: AnyDirector,
    { ref, hash }: Address,
    runId: string,
  ): AnyDirector {
    const isMeant = hash === d.hash || d.takesOver?.includes(hash ?? "");
    if (hash !== undefined && !isMeant && "version" in d) {
      const version = String(d.version);
      this.warn(
        `taken:${ref}:${hash}`,
        `run ${runId} began in a version of ${ref} that is not here, and goes on in version ${version}: if that was not meant, put the version it began in into previous`,
      );
    }
    return d;
  }
}
