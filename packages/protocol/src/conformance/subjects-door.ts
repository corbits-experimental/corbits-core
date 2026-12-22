import {
  withIntegrity,
  type AppendRequest,
  type AppendResult,
  type Event,
  type LogStore,
} from "../index.ts";
import { stubIntegrity } from "./cases/integrity-stub.ts";

// `integrity.door`: what the node's door in front of its log store asks of
// that store and answers its caller, under the conformance scheme. The
// store is a script, one answer a call in turn, so a row says exactly what
// the door saw and shows exactly what it did; a call the script has no
// answer for, or an answer to another call, fails the row.

type Scripted =
  | { readonly read: readonly Event[] }
  | { readonly append: AppendResult }
  // The store refuses the append as malformed: it rejects.
  | { readonly rejects: true };

interface DoorGiven {
  readonly requests: readonly AppendRequest[];
  readonly store: readonly Scripted[];
}

const unscripted = (call: string): Promise<never> =>
  Promise.reject(new Error(`the row scripts no answer to this ${call}`));

export async function door(given: DoorGiven): Promise<unknown> {
  const asked: unknown[] = [];
  const script = [...given.store];
  const store = {
    append: (request: AppendRequest) => {
      asked.push({ append: request });
      const next = script.shift();
      if (next !== undefined && "rejects" in next) {
        return Promise.reject(new Error("malformed"));
      }
      return next !== undefined && "append" in next
        ? Promise.resolve(next.append)
        : unscripted("append");
    },
    read: ({ runId, fromSeq }: Parameters<LogStore["read"]>[0]) => {
      asked.push({ read: { runId, fromSeq } });
      const next = script.shift();
      return next !== undefined && "read" in next
        ? Promise.resolve([...next.read])
        : unscripted("read");
    },
  } as unknown as LogStore;
  const front = withIntegrity(store, { scheme: stubIntegrity() });
  const answers = await given.requests.reduce<Promise<unknown[]>>(
    async (before, request) => [
      ...(await before),
      await front.append(request).catch((error: unknown) => ({
        rejected: error instanceof Error ? error.message : String(error),
      })),
    ],
    Promise.resolve([]),
  );
  // As JSON, as any testee answers: an absent key is no key.
  return JSON.parse(JSON.stringify({ asked, answers })) as unknown;
}
