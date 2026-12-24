import type { Book } from "./book.ts";
import type { Asked, Kept } from "./format.ts";

// What comes to a run from outside, before or after a step asks for it.

// The kind of input a step takes, where it takes one.
export function takes(asked: Asked): string | undefined {
  if ("message" in asked) return "input.message";
  return "input" in asked ? asked.input.kind : undefined;
}

// What came for a step before it began, and no step has taken.
export function early(
  book: Book,
  asked: Asked,
): Kept | { data: unknown } | undefined {
  if ("signal" in asked) {
    const { name, of } = asked.signal;
    const found = book.state.signals.unmatched.find(
      (s) => s.signalName === name && s.correlationId === of,
    );
    return found && { data: found.payload };
  }
  const taken = new Set(
    Object.values(book.state.steps).map((s) => s.inputId as string),
  );
  return book.d.kept.find(
    (k) => k.kind === takes(asked) && !taken.has(k.inputId),
  );
}

// Has the kernel hold the wait. A message and a module's input are awaited
// as a signal named for their kind.
export function awaitInput(book: Book, step: string, asked: Asked): void {
  if ("signal" in asked) {
    const { name: signalName, of } = asked.signal;
    const id = of === undefined ? {} : { correlationId: of };
    book.append("signal.awaited", { stepId: step, signalName, ...id });
    return;
  }
  const signalName = takes(asked);
  if (signalName === undefined) return;
  book.append("signal.awaited", { stepId: step, signalName });
}

export function awaitNoMore(book: Book, step: string): void {
  const own = book.state.signals.awaited.filter((a) => a.stepId === step);
  for (const one of own) book.append("signal.abandoned", one);
}
