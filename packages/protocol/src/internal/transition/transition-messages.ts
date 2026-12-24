import { parentOf } from "../projections/readers.ts";
import type { Event } from "../events/schema.ts";
import { NODE_IDS } from "../shapes/ids.ts";
import { TO_PARENT } from "../projections/children.ts";
import type { RunState } from "../projections/run-state.ts";
import { OK, reject, type Verdict } from "./transition-result.ts";

function receives(state: RunState, to: string): boolean {
  if (to === TO_PARENT) return parentOf(state) !== undefined;
  const child = state.children[to];
  return child !== undefined && child.status === undefined;
}

// A run addresses its parent and its live children and no other run, under
// an id the receiver takes as an input's: one the node mints or a module
// owns would be refused there, and one used before would be dropped as a
// repeat of the first message.
export function checkMessages(state: RunState, event: Event): Verdict {
  if (event.kind !== "message.sent") return OK;
  const { messageId, to } = event.data;
  if (!receives(state, to)) {
    return reject(
      "message-receiver",
      to === TO_PARENT
        ? "message.sent to parent: no parent started this run"
        : `message.sent to ${to}, which is not a live child of this run`,
    );
  }
  const taken = state.messages.some((sent) => sent.messageId === messageId);
  if (taken || messageId.startsWith(NODE_IDS) || messageId.includes(":")) {
    return reject(
      "message-id-free",
      taken
        ? `message ${messageId} was already sent`
        : `message.sent has id ${messageId}: one that begins ${NODE_IDS} is a node's, and one with a colon a module's`,
    );
  }
  return OK;
}
