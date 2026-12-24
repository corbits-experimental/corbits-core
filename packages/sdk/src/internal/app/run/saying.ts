import { heard } from "../failed.ts";
import { once } from "../node/warnings.ts";
import type { AnyDirector } from "../typed.ts";
import type { Answers } from "./answers.ts";
import type { Door } from "./door.ts";

/** A door as the runs behind it are read through. */
export interface Speaking extends Door {
  /** Tells `onWarning` once for each key. */
  readonly say: (key: string, message: string) => void;
}

/** One run as its reader has it. */
export interface One {
  readonly door: Speaking;
  readonly answers: Answers;
  readonly id: string;
  readonly d: AnyDirector | undefined;
  /** It was started through this handle's own definition. */
  readonly isBegun?: boolean;
}

/** What a node refuses comes as a `Failed`, whichever node it was. */
export const saying = (door: Door): Speaking => ({
  ...door,
  say: once(door.warn),
  start: (d, input, o) => heard(door.start(d, input, o)),
  report: (id, d) => heard(door.report(id, d), id),
  look: (id) => heard(door.look(id), id),
  state: (id, d) => heard(door.state(id, d), id),
  events: (id, o) => heard(door.events(id, o), id),
  answer: (g, a) => heard(door.answer(g, a), g.runId),
  push: (id, i) => heard(door.push(id, i), id),
  send: (id, m) => heard(door.send(id, m), id),
  cancel: (id, reason, by) => heard(door.cancel(id, reason, by), id),
  list: (q) => heard(door.list(q)),
  delete: (id) => heard(door.delete(id), id),
  bytes: (id, ...what) => heard(door.bytes(id, ...what), id),
  gates: (q) => heard(door.gates(q)),
});
