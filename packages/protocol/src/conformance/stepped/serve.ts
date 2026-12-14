import type { Json, Started, Testee } from "./row.ts";
import { outcomeReply, type WireReply, type WireRequest } from "./wire.ts";

// The testee side of the stdio contract (wire.ts): answers each line of
// `lines` on `testee`, writing one reply a line. A call is answered when
// its outcome settles, so a pending call never holds up the next request.
export async function serveTestee(
  testee: Testee,
  lines: AsyncIterable<string>,
  write: (line: string) => void,
): Promise<void> {
  const calls = new Map<number, Started>();
  const send = (reply: WireReply) => write(`${JSON.stringify(reply)}\n`);
  for await (const line of lines) {
    if (line.trim() === "") continue;
    const request = JSON.parse(line) as WireRequest;
    try {
      const ok = await answer(testee, calls, request, send);
      if (ok !== undefined) send({ id: request.id, ok });
    } catch (error) {
      send({ id: request.id, error: String(error) });
    }
  }
}

const str = (value: Json | undefined): string => String(value ?? "");

// The reply to `request`, or undefined for a call, answered by itself.
async function answer(
  testee: Testee,
  calls: Map<number, Started>,
  request: WireRequest,
  send: (reply: WireReply) => void,
): Promise<Json | undefined> {
  const { id, op } = request;
  if (op === "hello")
    return { format: 1, ...(await testee.hello()) } as unknown as Json;
  if (op === "open") {
    const clock = request["clock"];
    const opened = await testee.open(
      str(request["port"]),
      typeof clock === "string" ? clock : undefined,
    );
    return opened as Json;
  }
  if (op === "another")
    return testee.another(str(request["handle"])).then(() => ({}));
  if (op === "call") {
    const started = testee.call(
      str(request["handle"]) || "main",
      str(request["operation"]),
      request["request"],
      request["bytes"],
      { aborted: request["aborted"] === true, fed: request["fed"] === true },
    );
    calls.set(id, started);
    void started.reading?.then(() => send({ id, reading: true }));
    void started.outcome.then((outcome) => {
      calls.delete(id);
      send(outcomeReply(id, outcome));
    });
    return undefined;
  }
  return control(testee, calls, request);
}

async function control(
  testee: Testee,
  calls: Map<number, Started>,
  request: WireRequest,
): Promise<Json> {
  const started = calls.get(Number(request["call"]));
  switch (request.op) {
    case "feed":
      if (started === undefined) throw new Error("no such call");
      await testee.feed(
        started,
        request["bytes"] ?? null,
        request["end"] === true,
      );
      return {};
    case "cancel":
      if (started !== undefined) testee.cancel(started);
      return {};
    case "advance":
      await testee.advance(Number(request["ms"]));
      return {};
    case "close":
      await testee.close();
      return {};
    default:
      throw new Error(`no op ${request.op}`);
  }
}
