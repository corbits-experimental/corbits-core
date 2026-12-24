import type { Agent } from "../agent/spec.ts";
import { Failed, isFailed } from "../failed.ts";
import { runOf, standingIn } from "../run/run.ts";
import type { Gate, Message, Run } from "../run/types.ts";
import {
  moved,
  rested,
  told as withTelling,
  waitsInVain,
  type One,
} from "../run/waiting.ts";
import { partOf, Queue, replyOf } from "./reply.ts";
import type { Chat, ChatOptions, Part, Reply } from "./types.ts";

const contentOf = (message: string | Message): Message["content"] => {
  if (typeof message === "string") return message;
  const { content = "", ...more } = message;
  const keys = Object.keys(more);
  if (keys.length === 0) return content;
  throw new Failed({
    code: "first-message",
    message: `a conversation begins with what start takes, text or blocks: ${keys.join(" and ")} can come with a later message`,
  });
};

/** Gives messages to the conversation, and begins it with the first where it is not there. */
function speaker(
  { door, id }: One,
  a: Agent,
  run: Run,
  { onGate: _onGate, ...o }: ChatOptions,
): (message: string | Message) => Promise<void> {
  let isThere = false;
  const exists = async (): Promise<boolean> => {
    try {
      await run.state();
      return true;
    } catch (error) {
      if (isFailed(error, "no-such-run")) return false;
      throw error;
    }
  };
  return async (message) => {
    isThere ||= o.runId !== undefined && (await exists());
    if (isThere) {
      await run.send(message);
      return;
    }
    await door.start(a, contentOf(message), { ...o, runId: id });
    isThere = true;
  };
}

const keyOf = (g: Gate): string => `${g.runId}/${g.id}`;

/** Tells of each gate once: one is told when `onGate` came back, and until then it is told again. */
function teller(
  id: string,
  onGate: ChatOptions["onGate"],
): (gates: readonly Gate[]) => Promise<boolean> {
  const told = new Set<string>();
  return async (gates) => {
    const first = gates.find((g) => !told.has(keyOf(g)));
    if (!first) return false;
    if (!onGate) {
      const what = first.call ? `the call of ${first.call.tool}` : first.name;
      const message = `${what} waits for a person: give chat an onGate`;
      throw new Failed({ code: "waits-for-answer", message }, id);
    }
    await onGate(first);
    told.add(keyOf(first));
    return true;
  };
}

// Waits for what `onGate` left open. In a test nobody else answers it: once all is at rest, and still is when looked at again, that is an error.
async function stillOpen(
  one: One,
  report: Parameters<typeof moved>[1],
  isLast: boolean,
): Promise<boolean> {
  const { othersRest } = one.door;
  if (!othersRest) {
    await moved(one, report);
    return false;
  }
  if (await othersRest()) return false;
  if (!isLast) return true;
  const hint = "onGate came back and nobody has answered it";
  throw waitsInVain(one, report, { code: "waits", hint });
}

export function chatOf<Out>(
  one: One,
  a: Agent<Out, true>,
  options: ChatOptions,
): Chat<Out> {
  const { door, id } = one;
  const run = runOf<unknown>(one);
  const say = speaker(one, a, run, options);
  const tell = teller(id, options.onGate);
  const answer = async (isLast = false): Promise<Out> => {
    const report = await rested(one);
    const at = standingIn<Out>(one, report);
    if (at.error) throw at.error;
    if (at.status === "completed") return at.output;
    if (at.gates.length === 0) return a.read?.(at.reply ?? "") as Out;
    if (await tell(at.gates)) return answer();
    return answer(await stillOpen(one, report, isLast));
  };
  let before: Promise<unknown> = Promise.resolve();
  const send = (message: string | Message): Reply<Out> => {
    const parts = new Queue<Part>();
    const earlier = before;
    const work = async (): Promise<Out> => {
      await Promise.allSettled([earlier]);
      const off = door.hear?.(id, (d) => {
        const part = partOf(d);
        if (part) parts.push(part);
      });
      try {
        await say(message);
        return await withTelling(one, () => answer());
      } finally {
        off?.();
        parts.end();
      }
    };
    const done = work();
    // What it throws is for whoever awaits it or reads its parts; the next message goes on all the same.
    before = Promise.allSettled([done]);
    return replyOf(parts, done);
  };
  return { id, run, send, calls: run.calls };
}
