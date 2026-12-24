import {
  inputProblem,
  withBytes,
  type Event,
  type Failure,
  type NewInput,
  type PutBytes,
  type RunState,
} from "@corbits-experimental/core-protocol";
import { Failed, isFailed } from "../failed.ts";
import { versionsOf } from "../typed.ts";
import { later } from "./later.ts";
import { sameKind } from "./standing.ts";
import { told, untaken, type One } from "./waiting.ts";

type InputOf = { readonly inputId?: string };
type InOrder = <T>(give: () => Promise<T>) => Promise<T>;

/** Does one thing after the other, whatever became of the one before. */
export function ordered(): InOrder {
  let given: Promise<unknown> = Promise.resolve();
  return (give) => {
    const before = given;
    const mine = (async () => {
      await Promise.allSettled([before]);
      return give();
    })();
    given = mine;
    return mine;
  };
}

const taken = (e: Event | undefined, id: string): Event => {
  if (e?.kind === "input.refused") {
    const { code = "refused", message = "the run refused it" } =
      e.data as Partial<Failure>;
    throw new Failed({ code, message }, id);
  }
  if (e) return e;
  throw new Failed(
    {
      code: "not-taken",
      message:
        "the run ended, or the runtime was closed, before it took the input",
    },
    id,
  );
};

// Drives a run until what became of an input is in its log; what the drive throws is thrown here.
async function heardOf(
  { door, id, d }: One,
  inputId: string,
  from: number,
): Promise<Event | undefined> {
  const over = new AbortController();
  const seen = (async (): Promise<Event | undefined> => {
    for await (const e of door.watch(id, from, over.signal)) {
      if ((e.data as InputOf).inputId === inputId) return e;
    }
    return undefined;
  })();
  const { promise: threw, reject } = Promise.withResolvers<never>();
  void (async (): Promise<void> => {
    try {
      await door.report(id, d);
    } catch (error) {
      reject(error);
    }
  })();
  try {
    return await Promise.race([seen, threw]);
  } finally {
    over.abort();
    await Promise.allSettled([seen]);
  }
}

// What `bytes(..)` is once it is written, before anybody has read it.
const named: PutBytes = (_, mediaType) =>
  Promise.resolve({ blob: `sha256-${"0".repeat(64)}`, mediaType, size: 0 });

// What the run could only refuse is not written down: of a module it does not list, or of another shape. Where nobody has taken the run yet, it may still go on in any version of `d`.
async function checked(
  { door, id, d }: One,
  input: NewInput,
  state: RunState,
): Promise<void> {
  const { directorHash: hash } = state.status;
  const of = d ?? (await door.holds?.(id));
  const written = await withBytes(input, named);
  const wrong = (of ? versionsOf(of) : [])
    .filter((one) => hash === undefined || one.hash === hash)
    .map((one) => inputProblem(one, written, state));
  const [first] = wrong;
  if (first && wrong.every((one) => one !== undefined)) {
    throw new Failed(first, id);
  }
}

// Nobody waits for it, so what the run does not take is told.
function watched({ door, id }: One, inputId: string, from: number): void {
  const look = async (): Promise<boolean> => {
    const { status } = (await door.state(id)).status;
    const e = (await door.events(id, { from })).find(
      (one) => (one.data as InputOf).inputId === inputId,
    );
    if (!e && status === "running") return false;
    try {
      taken(e, id);
    } catch (error) {
      const { code, message } = error as Failed;
      door.warn(`run ${id} did not take ${inputId} (${code}): ${message}`);
    }
    return true;
  };
  later(async () => {
    try {
      return await look();
    } catch (error) {
      return !isFailed(error, "unreachable");
    }
  });
}

// An id set, or as a hub serves it a record.
const holds = (ids: unknown, id: string): boolean =>
  typeof (ids as { has?: unknown }).has === "function"
    ? (ids as { has(one: string): boolean }).has(id)
    : id in (ids as object);

type Given = (
  input: NewInput,
  options?: { readonly wait?: boolean },
) => Promise<Event | void>;
/** Gives an input, and comes back with the event it became. */
export function pusherOf(one: One, inOrder: InOrder): Given {
  const { door, id, d } = one;
  const push: Given = async (input, { wait = true } = {}) => {
    const { inputId = "" } = input.data as InputOf;
    const { from, isNew } = await inOrder(async () => {
      const state = await door.state(id);
      sameKind(id, state.status.directorRef, d);
      const isGiven = holds(state.inputIds, inputId);
      if (!isGiven) {
        await checked(one, input, state);
        await door.push(id, input);
      }
      return { from: state.head + 1, isNew: !isGiven };
    });
    if (!wait) {
      if (isNew) watched(one, inputId, from);
      return door.drive(id, d);
    }
    if (isNew) {
      const heard = await told(one, () => heardOf(one, inputId, from), untaken);
      return taken(heard, id);
    }
    // Given before, as a webhook does that is sent twice: what became of it the first time.
    const log = await door.events(id);
    return taken(
      log.find((e) => (e.data as InputOf).inputId === inputId),
      id,
    );
  };
  return push;
}
