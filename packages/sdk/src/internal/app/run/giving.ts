import { Failed, isFailed } from "../failed.ts";
import { ordered, pusherOf } from "./pushing.ts";
import type { Run } from "./types.ts";
import type { One } from "./waiting.ts";

/** All that is given to a run, one after the other: it comes to it in that order. */
export function givingTo(
  one: One,
  same: () => Promise<void>,
): Pick<Run, "send" | "push" | "stop" | "cancel"> {
  const { door, id, d } = one;
  const inOrder = ordered();
  const push = pusherOf(one, inOrder);
  return {
    push: push as Run["push"],
    send: async (message) => {
      await inOrder(async () => {
        await same();
        await (typeof message === "string"
          ? door.send(id, message)
          : door.push(id, {
              kind: "input.message",
              data: { inputId: door.newId(), message },
            }));
      });
      door.drive(id, d);
    },
    stop: async (reason, options) => {
      const inputId = `durable:${door.newId()}`;
      try {
        const data = { inputId, data: { reason } };
        await push({ kind: "input.durable:stop", data } as never, options);
      } catch (error) {
        if (!isFailed(error, "unknown-module")) throw error;
        const message =
          "stop ends a workflow written as a function and undoes what it did, and this run is none: use cancel, which undoes nothing";
        throw new Failed({ code: "nothing-to-undo", message }, id);
      }
    },
    cancel: async (reason, by = {}) => {
      await same();
      await door.cancel(id, reason, by);
      door.drive(id, d);
    },
  };
}
