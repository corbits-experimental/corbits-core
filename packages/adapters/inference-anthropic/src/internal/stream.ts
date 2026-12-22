// Accumulates one Messages API event stream into the assistant Turn, its
// usage and why it stopped.

import {
  asObject,
  asString,
  Fault,
  malformed,
  parseArguments,
  providerFailure,
  type InferenceDelta,
  type ProviderStream,
} from "@corbits-experimental/core-adapter-kit";
import {
  type ContentBlock,
  type PortOutput,
  type StopReason,
  type TokenUsage,
  type Turn,
} from "@corbits-experimental/core-protocol";
import { toolNames } from "./request.ts";

type Json = Record<string, unknown>;
type CitationBlock = Extract<ContentBlock, { type: "citation" }>;
type Slot =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string; signature?: string }
  | { type: "redacted_thinking"; data: string }
  | { type: "tool_call"; id: string; name: string; json: string };

const mismatch = (message: string) => malformed("anthropic", message);

function toSlot(block: Json): Slot | undefined {
  switch (block["type"]) {
    case "text":
      return { type: "text", text: asString(block["text"]) };
    case "thinking":
      return { type: "thinking", thinking: asString(block["thinking"]) };
    case "redacted_thinking":
      // The opaque blob must echo back verbatim; one missing is corrupt.
      if (typeof block["data"] !== "string") {
        throw mismatch("redacted_thinking without data");
      }
      return { type: "redacted_thinking", data: block["data"] };
    case "tool_use":
      return {
        type: "tool_call",
        id: asString(block["id"]),
        name: toolNames.decode(asString(block["name"])),
        json: "",
      };
    default:
      // Server-tool blocks have no Turn shape and are not accumulated.
      return undefined;
  }
}

// Anthropic's input_tokens already leaves out the cached tokens, and
// output_tokens includes thinking, as the inference usage rules count them.
const USAGE = [
  ["input", "input_tokens"],
  ["output", "output_tokens"],
  ["cacheRead", "cache_read_input_tokens"],
  ["cacheWrite", "cache_creation_input_tokens"],
] as const;

const STOP: Readonly<Record<string, StopReason>> = {
  end_turn: "end",
  stop_sequence: "end",
  pause_turn: "end",
  max_tokens: "max-tokens",
  tool_use: "tool-use",
  refusal: "refusal",
};

const DELTAS = new Set([
  "text_delta",
  "thinking_delta",
  "signature_delta",
  "input_json_delta",
]);

const SERVER_BLOCKS = new Set([
  "server_tool_use",
  "web_search_tool_result",
  "web_fetch_tool_result",
]);

export class MessageStream implements ProviderStream {
  // Anthropic reports no separate thinking count; it is inside `output`.
  private readonly usage: TokenUsage = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    thinking: 0,
  };
  private stopped = false;
  private stopReason: StopReason = "end";
  private readonly slots = new Map<number, Slot>();
  // Server-tool blocks still stream deltas, which must not fail the turn.
  private readonly ignored = new Set<number>();
  private readonly citations = new Map<string, CitationBlock>();
  private model: string;
  private readonly emit: (delta: InferenceDelta) => void;

  constructor(model: string, emit: (delta: InferenceDelta) => void) {
    this.model = model;
    this.emit = emit;
  }

  push(data: string): boolean {
    let event: Json;
    try {
      event = asObject(JSON.parse(data));
    } catch {
      throw mismatch("malformed JSON in an event");
    }
    const index = typeof event["index"] === "number" ? event["index"] : -1;
    switch (event["type"]) {
      case "message_start": {
        const message = asObject(event["message"]);
        this.model = asString(message["model"]) || this.model;
        this.readUsage(asObject(message["usage"]));
        break;
      }
      case "content_block_start":
        this.start(index, asObject(event["content_block"]));
        break;
      case "content_block_delta":
        if (this.ignored.has(index)) break;
        this.delta(this.slots.get(index), asObject(event["delta"]));
        break;
      case "message_delta": {
        const reason = asString(asObject(event["delta"])["stop_reason"]);
        this.stopReason = STOP[reason] ?? this.stopReason;
        this.readUsage(asObject(event["usage"]));
        break;
      }
      case "message_stop":
        this.stopped = true;
        break;
      case "error": {
        const error = asObject(event["error"]);
        throw new Fault(providerFailure("anthropic", undefined, error));
      }
      default:
      // ping, content_block_stop, and event types newer than this adapter.
    }
    return !this.stopped;
  }

  private start(index: number, block: Json): void {
    const slot = toSlot(block);
    if (slot !== undefined) this.slots.set(index, slot);
    else if (SERVER_BLOCKS.has(asString(block["type"])))
      this.ignored.add(index);
    // A call opens as soon as its id and name are known, so a display
    // can name the tool before its arguments arrive, or when it has none.
    if (slot?.type === "tool_call") {
      const { id, name } = slot;
      this.emit({ type: "tool_call", id, name, argumentsJson: "" });
    }
  }

  output(): PortOutput<"inference", "complete"> | undefined {
    if (!this.stopped) return undefined;
    const { usage, stopReason } = this;
    return { turn: this.turn(), usage, stopReason };
  }

  private turn(): Turn {
    const content: ContentBlock[] = [];
    const ordered = [...this.slots].toSorted(([a], [b]) => a - b);
    for (const [, slot] of ordered) {
      if (slot.type === "tool_call") {
        const { id, name, json } = slot;
        const args = parseArguments(json);
        content.push({ type: "tool_call", id, name, arguments: args });
      } else if (slot.type !== "text" || slot.text !== "") content.push(slot);
    }
    content.push(...this.citations.values());
    const { model } = this;
    return { role: "assistant", content, model, at: new Date().toISOString() };
  }

  // Usage is cumulative: message_delta restates the final counts, so a field
  // it reports replaces what message_start gave.
  private readUsage(usage: Json): void {
    for (const [field, wire] of USAGE) {
      const value = usage[wire];
      if (typeof value === "number") this.usage[field] = value;
    }
  }

  // Only web citations carry a url; one passage cited twice is kept once.
  private cite(citation: Json): void {
    const uri = asString(citation["url"]);
    if (uri === "") return;
    const title = asString(citation["title"]);
    const citedText = asString(citation["cited_text"]) || title || uri;
    const source = title === "" ? { uri } : { uri, title };
    const key = JSON.stringify([uri, citedText]);
    this.citations.set(key, { type: "citation", citedText, source });
  }

  private delta(slot: Slot | undefined, delta: Json): void {
    const kind = asString(delta["type"]);
    const fragment = asString(
      delta["text"] ?? delta["thinking"] ?? delta["partial_json"],
    );
    if (kind === "text_delta" && slot?.type === "text") {
      slot.text += fragment;
      this.emit({ type: "text", text: fragment });
    } else if (kind === "thinking_delta" && slot?.type === "thinking") {
      slot.thinking += fragment;
      this.emit({ type: "thinking", thinking: fragment });
    } else if (kind === "signature_delta" && slot?.type === "thinking") {
      slot.signature = asString(delta["signature"]);
    } else if (kind === "input_json_delta" && slot?.type === "tool_call") {
      slot.json += fragment;
      // The empty piece Anthropic sends first carries nothing past the
      // opening delta.
      if (fragment !== "") {
        const { id, name } = slot;
        this.emit({ type: "tool_call", id, name, argumentsJson: fragment });
      }
    } else if (kind === "citations_delta" && slot?.type === "text") {
      this.cite(asObject(delta["citation"]));
    } else if (DELTAS.has(kind)) {
      throw mismatch(`${kind} for a block of another type`);
    }
    // Delta types newer than this adapter are not kept.
  }
}
