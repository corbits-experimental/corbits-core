import type { Testee, TesteeAnswer } from "../src/conformance/rows.ts";
import { whyDied } from "../src/conformance/stepped/died.ts";

// A testee process spoken to over stdin and stdout, one JSON line each way.
// One that ends, or answers with what is no JSON, answers nothing more: every
// row it was asked and is asked from then on fails and says so.
export function stdioTestee(command: string): {
  testee: Testee;
  close(): void;
} {
  const child = Bun.spawn(["sh", "-c", command], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
  });
  const waiting = new Map<number, (reply: TesteeAnswer) => void>();
  let died: string | undefined;
  const read = async (): Promise<void> => {
    const decoder = new TextDecoder();
    let held = "";
    for await (const chunk of child.stdout) {
      held += decoder.decode(chunk, { stream: true });
      for (let end = held.indexOf("\n"); end >= 0; end = held.indexOf("\n")) {
        const reply = JSON.parse(held.slice(0, end)) as { id: number };
        held = held.slice(end + 1);
        waiting.get(reply.id)?.(reply as never);
        waiting.delete(reply.id);
      }
    }
  };
  const end = async (): Promise<void> => {
    const broke = await read().then(() => null, String);
    // One that closed its output, or wrote no JSON, may live on.
    if (broke !== null) child.kill();
    void child.stdin.end();
    died = broke ?? whyDied(await child.exited);
    for (const settle of waiting.values()) settle({ died });
    waiting.clear();
  };
  void end();
  let next = 0;
  const testee: Testee = (subject, given) => {
    if (died !== undefined) return { died };
    next += 1;
    const id = next;
    const reply = new Promise<TesteeAnswer>((resolve) => {
      waiting.set(id, resolve);
    });
    write(child.stdin, { id, op: "call", subject, given });
    return reply;
  };
  return { testee, close: () => void child.stdin.end() };
}

const ignored = (): void => {};

// A write to a process that is gone fails, at once or later: its end is what
// the row says.
function write(stdin: Bun.FileSink, request: object): void {
  try {
    void Promise.resolve(stdin.write(`${JSON.stringify(request)}\n`)).catch(
      ignored,
    );
    void Promise.resolve(stdin.flush()).catch(ignored);
  } catch {
    ignored();
  }
}
