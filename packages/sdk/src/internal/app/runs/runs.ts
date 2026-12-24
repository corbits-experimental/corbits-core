import { chatOf } from "../chat/chat.ts";
import type { ChatOptions } from "../chat/types.ts";
import type { AnyDirector } from "../typed.ts";
import { Answers } from "../run/answers.ts";
import type { Door } from "../run/door.ts";
import { gateOf } from "../run/gate.ts";
import { runOf } from "../run/run.ts";
import { saying } from "../run/saying.ts";
import type { Runs } from "./face.ts";
import type { Run } from "../run/types.ts";

export function runsOf(node: Door): Runs {
  const door = saying(node);
  const answers = new Answers(door);
  const run = <Out>(id: string, d?: AnyDirector, isBegun = false): Run<Out> =>
    runOf<Out>({ door, answers, id, d, isBegun });
  return {
    start: async (d, ...[input, o = {}]) => {
      const { trigger } = o as { trigger?: { payload?: unknown } };
      d.fit?.(trigger ? trigger.payload : (input ?? null));
      const id = await door.start(d, trigger ? undefined : (input ?? null), o);
      door.drive(id, d);
      // Who names a version has asked for that one.
      return run(id, d, !("hash" in o));
    },
    open: ((a: string | AnyDirector, b?: string) =>
      typeof a === "string" ? run(a) : run(b ?? "", a)) as Runs["open"],
    gates: async (q = {}) =>
      (await door.gates(q))
        .filter((g) => !answers.has(g))
        .map((g) => gateOf(door, answers)(g)),
    live: async (q = {}) =>
      (await door.list({ ...q, live: true })).map((id) => run(id)),
    runs: async (q = {}) => (await door.list(q)).map((id) => run(id)),
    chat: (a, o = {}) => {
      const id = (o as ChatOptions).runId ?? door.newId();
      return chatOf({ door, answers, id, d: a }, a, o);
    },
  };
}
