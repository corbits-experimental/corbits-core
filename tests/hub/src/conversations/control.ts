// The control channel of a hub conversation, for a runner in another
// language that speaks HTTP to the hub itself (conformance-go/hub.go): one
// JSON object a line each way on stdin and stdout, each request answered
// `{id, ok}` or `{id, error}` in turn.
//
//   {"id","op":"open","clock"?}        a fresh TypeScript hub behind a
//                                      localhost port: ok {base, bases,
//                                      tokens}, `bases` every process's
//   {"id","op":"configure","with"}     the hub opened again so configured
//                                      (hub-testee.ts): ok as open's
//   {"id","op":"advance","ms"}         the hub's clock and its stores' on
//   {"id","op":"revoke","name"}        authenticate stops answering for name
//   {"id","op":"store","call","with","bytes"?}
//                                      a store operation past the door
//                                      (`inbox-pull`, ...): ok its answer;
//                                      `bytes` (base64) its byte stream, as
//                                      `blobs-put` takes them
//   {"id","op":"store-calls"}          what the hub asked of its stores since
//                                      this was last read
//   {"id","op":"close"}                the hub stopped
//
// Usage: bun tests/hub/src/conversations/control.ts

import { createInterface } from "node:readline";
import { HubSession, type Configure } from "./session.ts";
import { typescriptHub } from "./target.ts";

interface Line {
  readonly id: number;
  readonly op: string;
  readonly clock?: string;
  readonly with?: unknown;
  readonly ms?: number;
  readonly name?: string;
  readonly call?: string;
  readonly bytes?: string;
}

const opened = (session: HubSession) => ({
  base: session.open.base,
  bases: session.open.bases,
  tokens: Object.fromEntries(
    Object.entries(session.config.credentials).map(([n, c]) => [n, c.token]),
  ),
});

export async function answer(
  session: HubSession,
  line: Line,
): Promise<unknown> {
  switch (line.op) {
    case "open":
      await session.start(line.clock);
      return opened(session);
    case "configure":
      await session.configure(line.with as Configure);
      return opened(session);
    case "advance":
      return session.advance(line.ms ?? 0) ?? null;
    case "revoke":
      return session.revoke(line.name ?? "") ?? null;
    case "store": {
      const bytes =
        line.bytes === undefined
          ? undefined
          : Uint8Array.fromBase64(line.bytes);
      const stored = await session.store(line.call ?? "", line.with, bytes);
      if (stored === undefined) throw new Error(`no store call ${line.call}`);
      return stored.answer;
    }
    case "store-calls":
      return session.storeCalls();
    case "close":
      await session.close();
      return null;
    default:
      throw new Error(`no control op ${line.op}`);
  }
}

if (import.meta.main) {
  const session = new HubSession(typescriptHub(true));
  for await (const text of createInterface({ input: process.stdin })) {
    if (text.trim() === "") continue;
    const line = JSON.parse(text) as Line;
    const reply = await answer(session, line).then(
      (ok) => ({ id: line.id, ok }),
      (error: unknown) => ({ id: line.id, error: String(error) }),
    );
    process.stdout.write(`${JSON.stringify(reply)}\n`);
  }
  await session.close();
}
