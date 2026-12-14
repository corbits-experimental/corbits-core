import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Hello, Json, Outcome, Started, Testee } from "./row.ts";
import { replyOutcome, type WireReply } from "./wire.ts";

// The runner side of the stdio contract (wire.ts): a testee process in any
// language, spawned from `command`, as a `Testee`.

interface Waiting {
  settle(reply: WireReply): void;
  reading?: () => void;
}

export function stdioTestee(command: string): Testee & { end(): void } {
  const child = spawn("sh", ["-c", command], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const waiting = new Map<number, Waiting>();
  createInterface({ input: child.stdout }).on("line", (line) => {
    if (line.trim() === "") return;
    const reply = JSON.parse(line) as WireReply;
    const held = waiting.get(reply.id);
    if ("reading" in reply) return held?.reading?.();
    waiting.delete(reply.id);
    held?.settle(reply);
  });
  let ids = 0;
  const send = (op: string, fields: Record<string, Json | undefined>) => {
    const id = (ids += 1);
    const reply = new Promise<WireReply>((settle) => {
      waiting.set(id, { settle });
    });
    child.stdin.write(`${JSON.stringify({ id, op, ...fields })}\n`);
    return { id, reply };
  };
  const ask = async (
    op: string,
    fields: Record<string, Json | undefined> = {},
  ) => {
    const reply = await send(op, fields).reply;
    if ("error" in reply)
      throw new Error(`the testee could not ${op}: ${reply.error}`);
    return "ok" in reply ? reply.ok : null;
  };
  return testeeOver(ask, send, waiting, () => child.stdin.end());
}

type Ask = (
  op: string,
  fields?: Record<string, Json | undefined>,
) => Promise<Json>;
type Send = (
  op: string,
  fields: Record<string, Json | undefined>,
) => { id: number; reply: Promise<WireReply> };

function testeeOver(
  ask: Ask,
  send: Send,
  waiting: Map<number, Waiting>,
  end: () => void,
): Testee & { end(): void } {
  // The injected clock is the runner's to read: it starts where `open`
  // put it and moves only by `advance`.
  let clock: number | undefined;
  return {
    hello: async () => (await ask("hello")) as unknown as Hello,
    open: async (port, at) => {
      clock = at === undefined ? undefined : Date.parse(at);
      return (await ask("open", { port, clock: at })) as { fixture?: Json };
    },
    another: async (handle) => void (await ask("another", { handle })),
    call: (handle, operation, request, bytes, options): Started => {
      const { id, reply } = send("call", {
        handle,
        operation,
        request,
        bytes,
        aborted: options.aborted === true,
        fed: options.fed === true,
      });
      const outcome: Promise<Outcome> = reply.then(replyOutcome);
      if (!options.fed) return { id, outcome };
      const reading = new Promise<void>((resolve) => {
        const held = waiting.get(id);
        if (held !== undefined) held.reading = resolve;
      });
      return { id, outcome, reading };
    },
    feed: async (started, bytes, last) =>
      void (await ask("feed", { call: started.id, bytes, end: last })),
    cancel: (started) => void ask("cancel", { call: started.id }),
    advance: async (ms) => {
      await ask("advance", { ms });
      if (clock !== undefined) clock += ms;
    },
    now: () => clock ?? Date.now(),
    close: async () => void (await ask("close")),
    // Ends the process's input, so it exits.
    end,
  };
}
