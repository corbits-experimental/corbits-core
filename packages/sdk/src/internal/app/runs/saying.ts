import { heard } from "../failed.ts";
import { once } from "../node/warnings.ts";
import type { Door } from "../run/door.ts";
import type { Speaking } from "../run/one.ts";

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
