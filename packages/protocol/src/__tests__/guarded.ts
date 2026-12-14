import { abortable, aborted, type PortResult } from "../index.ts";

// A port that is not driven by intents honours AbortSignal the simplest way:
// refuse to start. The signal is optional, so it is the argument after
// `body`'s own, when there is one.
export function guarded<A extends unknown[], R>(
  body: (...args: A) => R,
): (...args: [...A, AbortSignal?]) => Promise<Awaited<R>> {
  return (...args) =>
    abortable(
      args[body.length] as AbortSignal | undefined,
      async (): Promise<Awaited<R>> =>
        await body(...(args.slice(0, body.length) as A)),
    );
}

// A driven op answers an aborted signal with a failed result, never a throw.
export function driven<T>(
  answer: (input: unknown) => PortResult<T>,
): (...args: unknown[]) => Promise<PortResult<T>> {
  return (...args) => {
    const signal = args.at(-1) as AbortSignal;
    return Promise.resolve(signal.aborted ? aborted() : answer(args[0]));
  };
}
