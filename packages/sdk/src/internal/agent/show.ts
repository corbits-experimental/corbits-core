import type {
  Attachment,
  Cause,
  InboundMessage,
} from "@corbits-experimental/core-protocol";
import type { Draft } from "../decision/draft.ts";
import { contextOf, type Shown } from "./context.ts";
import { asText, busy, shownTurn } from "./conversation.ts";
import { infer } from "./inference.ts";
import { onChildEnded } from "./spawn.ts";
import type { Agent } from "./spec.ts";

type Block = Exclude<Shown, string>[number];

// An image or PDF reaches the model as itself, by the blob it is in, which
// the inference adapter reads; anything else by its name and media type.
function media(attachment: Attachment): Block | undefined {
  const { name, blob, mediaType, size } = attachment;
  const source = { kind: "blob" as const, blob, mediaType, size };
  if (mediaType.startsWith("image/")) return { type: "image", source };
  if (mediaType === "application/pdf") {
    return { type: "document", source, title: name };
  }
  return undefined;
}

// How the agent shows a message by default: who it is from and its subject
// when it says, then its content (its payload as JSON when it has none),
// then its attachments. A signature's status is left out: the model cannot
// check it. A plain message shows as its text alone.
export function messageContent(message: InboundMessage): Shown {
  const { from, subject, content, payload, attachments = [] } = message;
  const header = [
    ...(from === undefined ? [] : [`From: ${from}`]),
    ...(subject === undefined ? [] : [`Subject: ${subject}`]),
  ];
  const named = attachments.map((a) => `${a.name} (${a.mediaType})`);
  const body =
    content ??
    (payload === undefined && named.length > 0 ? "" : asText(payload ?? {}));
  const text = [
    ...(header.length > 0 ? [header.join("\n")] : []),
    ...(body === "" && header.length + named.length > 0 ? [] : [body]),
    ...(named.length > 0 ? [`Attachments: ${named.join(", ")}`] : []),
  ].join("\n\n");
  const blocks = attachments.flatMap((a) => media(a) ?? []);
  return blocks.length === 0 ? text : [{ type: "text", text }, ...blocks];
}

// A message, a signal or a module's input, shown as `show` says, by
// default only a message and the end of a child whose call did not wait
// for it. A child's end a call waits on answers that call instead. Shown,
// it is a user turn, and asks the model unless something is still in
// motion.
export function shown(
  agent: Agent,
  d: Draft,
  cause: Cause & { type: "input" },
): void {
  const { event } = cause;
  const said =
    event.kind === "input.childEnded" ? onChildEnded(agent, d, event) : {};
  if (!said) return;
  const { fallback } = said;
  const custom = agent.show?.(contextOf(agent, d));
  const content =
    custom ??
    (event.kind === "input.message"
      ? messageContent(event.data.message)
      : (fallback ?? false));
  const turn = content === false ? undefined : shownTurn(content, d.at);
  if (!turn) return;
  const idle = !busy(d.state);
  d.turn(turn);
  if (idle) infer(agent, d);
}
