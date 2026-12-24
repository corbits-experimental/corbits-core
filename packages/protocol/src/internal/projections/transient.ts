import type { RunState } from "./run-state.ts";
import type { ContentBlock, Turn } from "../shapes/content.ts";
import type { PortResult } from "../events/intents.ts";
import type {
  DrivenPortName,
  OpName,
  PortInput,
  PortIssued,
  PortOutput,
  RecordedOutput,
} from "../events/port-ops.ts";

// What the executor holds in memory beside the log: material a port returned
// that the log must never carry but a later intent needs. Lost with the
// process, which is why a missing entry is retryable.
export interface TransientStore {
  // envelopeHash -> envelope
  envelopes: ReadonlyMap<string, string>;
}

type TransientDelta = Partial<{ envelopes: [string, string][] }>;

export function redactOutcome<P extends DrivenPortName, O extends OpName<P>>(
  port: P,
  name: O,
  output: PortOutput<P, O>,
): RecordedOutput<P, O> {
  if (port === "secrets" && name === "seal") {
    const { envelopeHash } = output as PortOutput<"secrets", "seal">;
    return { envelopeHash } as RecordedOutput<P, O>;
  }
  return output as RecordedOutput<P, O>;
}

// What the executor must remember from an output before it is redacted.
export function transientOf<P extends DrivenPortName, O extends OpName<P>>(
  port: P,
  name: O,
  output: PortOutput<P, O>,
): TransientDelta {
  if (port === "secrets" && name === "seal") {
    const { envelope, envelopeHash } = output as PortOutput<"secrets", "seal">;
    return { envelopes: [[envelopeHash, envelope]] };
  }
  return {};
}

function isToolResult(block: ContentBlock): boolean {
  return block.type === "tool_result";
}

// Results land one turn per call so each is in the log the moment it is
// known; a model wants one user turn answering every call, so consecutive
// user turns go as one, its tool results first.
function alternating(turns: readonly Turn[]): Turn[] {
  const merged: Turn[] = [];
  for (const turn of turns) {
    const previous = merged.at(-1);
    if (previous?.role !== "user" || turn.role !== "user") {
      merged.push(turn);
      continue;
    }
    const content = [...previous.content, ...turn.content];
    merged[merged.length - 1] = {
      ...previous,
      content: [
        ...content.filter((block) => isToolResult(block)),
        ...content.filter((block) => !isToolResult(block)),
      ],
    };
  }
  return merged;
}

// The turns an `inference.complete` sends: the first
// `conversation` entries of the run's conversation as it stood at the intent,
// then the intent's own `turns`. A count rather than a seq, so a director
// can name it before the executor has placed anything it decided.
function inferenceInput(
  issued: PortIssued<"inference", "complete">,
  state: RunState,
): PortInput<"inference", "complete"> {
  const { conversation = 0, turns = [], ...rest } = issued;
  const held = state.conversation
    .slice(0, conversation)
    .map((entry) => entry.turn);
  return { ...rest, turns: alternating([...held, ...turns]) };
}

// What hydrating an issued input reads beside it: the material the executor
// keeps, and the run's state as of the intent.
export interface Hydration {
  readonly transient: TransientStore;
  readonly state: RunState;
}

// Turns what a director issued (and the intent recorded) into what the port
// receives.
export function hydrateInput<P extends DrivenPortName, O extends OpName<P>>(
  port: P,
  name: O,
  issued: PortIssued<P, O>,
  from: Hydration,
): PortResult<PortInput<P, O>> {
  if (port === "inference" && name === "complete") {
    const input = inferenceInput(
      issued as PortIssued<"inference", "complete">,
      from.state,
    );
    return { ok: true, output: input as PortInput<P, O> };
  }
  if (port === "isolation" && name === "deliver") {
    const { envelopeHash, ...named } = issued as PortIssued<
      "isolation",
      "deliver"
    >;
    const envelope = from.transient.envelopes.get(envelopeHash);
    if (envelope === undefined) {
      const message = `no envelope held for hash ${envelopeHash}; seal again`;
      return {
        ok: false,
        error: { message, code: "envelope-lost", retryable: true },
      };
    }
    const input = { ...named, envelope } as PortInput<P, O>;
    return { ok: true, output: input };
  }
  return { ok: true, output: issued as PortInput<P, O> };
}
