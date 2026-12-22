import {
  classifyKind,
  parseNewInput,
  type NewInput,
} from "@corbits-experimental/core-protocol";

// Who sent a request, as the application in front of the adapter knows
// them, or undefined when it does not.
export type Authenticate = (
  req: Request,
) => string | undefined | Promise<string | undefined>;

// A message that names the input it is: `{ kind, data }` beside the
// `messageId` and `runId` any message may carry.
interface Typed {
  readonly kind: string;
  readonly data: Readonly<Record<string, unknown>>;
}

const isFields = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// The kinds a sender may name: an answer to a gate, and a module's input.
// Anything else a run hears is mail, or its node's to push.
function sendable(kind: string): boolean {
  const of = classifyKind(kind);
  return (
    kind === "input.answer" || (of.type === "module" && of.class === "input")
  );
}

// A module's input ids begin with its name, a kernel input's hold no
// colon.
function idFor(kind: string, inputId: string): string {
  const of = classifyKind(kind);
  return of.type === "module" ? `${of.module}:${inputId}` : inputId;
}

export function typedOf(posted: Record<string, unknown>): Typed | undefined {
  const { kind, data } = posted;
  return typeof kind === "string" && sendable(kind) && isFields(data)
    ? { kind, data }
    : undefined;
}

// The input a typed message is delivered as, sent by `principal` whatever
// its data claims; undefined when it is not one.
export function typedInput(
  { kind, data }: Typed,
  messageInput: string,
  principal: string,
): NewInput | undefined {
  const inputId = idFor(kind, messageInput);
  const stamped =
    kind === "input.answer" && isFields(data["answer"])
      ? { ...data, inputId, answer: { ...data["answer"], principal } }
      : { ...data, inputId, ...(kind === "input.answer" ? {} : { principal }) };
  const parsed = parseNewInput({ kind, data: stamped });
  return parsed.ok ? parsed.value : undefined;
}
