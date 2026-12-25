// Accumulates one Chat Completions chunk stream into the assistant Turn, its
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

// A tool call's streaming state: its argument fragments in `json`, and
// whether its opening delta has gone out; until then its fragments are
// held.
interface CallSlot {
  type: "tool_call";
  id: string;
  name: string;
  json: string;
  opened: boolean;
}

type Slot =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string }
  | { type: "refusal"; reason: string }
  | CallSlot;

const count = (value: unknown): number =>
  typeof value === "number" ? value : 0;

const STOP: Readonly<Record<string, StopReason>> = {
  stop: "end",
  length: "max-tokens",
  tool_calls: "tool-use",
  function_call: "tool-use",
  content_filter: "refusal",
};

// One chunk of the stream; throws the provider's error when it holds one.
function chunkOf(data: string): Json {
  let chunk: Json;
  try {
    chunk = asObject(JSON.parse(data));
  } catch {
    throw malformed("openai", "malformed JSON in a chunk");
  }
  if (chunk["error"] === undefined) return chunk;
  const error = asObject(chunk["error"]);
  throw new Fault(providerFailure("openai", undefined, error));
}

export class ChunkStream implements ProviderStream {
  private finished = false;
  private finishReason: StopReason = "end";
  // Chat Completions has no block index: text, thinking and refusal are one
  // block each and a tool call one per `tool_calls` slot, kept in the order
  // each first arrives.
  private readonly slots = new Map<string, Slot>();
  private wireUsage: Json = {};
  private model: string;
  private readonly emit: (delta: InferenceDelta) => void;

  constructor(model: string, emit: (delta: InferenceDelta) => void) {
    this.model = model;
    this.emit = emit;
  }

  // The usage chunk follows the finishing one, so a finished choice makes
  // the stream whole with or without [DONE].
  push(data: string): boolean {
    if (data === "[DONE]") return false;
    const chunk = chunkOf(data);
    this.model = asString(chunk["model"]) || this.model;
    // Every chunk but the last carries `usage: null`.
    if (asObject(chunk["usage"]) === chunk["usage"]) {
      this.wireUsage = asObject(chunk["usage"]);
    }
    const choices = Array.isArray(chunk["choices"]) ? chunk["choices"] : [];
    const choice = asObject(choices[0]);
    this.delta(asObject(choice["delta"]));
    const finish = choice["finish_reason"];
    if (typeof finish === "string") {
      this.openRemaining();
      this.finished = true;
      this.finishReason = STOP[finish] ?? "end";
    }
    return true;
  }

  private delta(delta: Json): void {
    // Relays name the reasoning field differently; the first present wins.
    const thinking = asString(delta["reasoning_content"] ?? delta["reasoning"]);
    if (thinking !== "") {
      this.slot("thinking", { type: "thinking", thinking: "" }).thinking +=
        thinking;
      this.emit({ type: "thinking", thinking });
    }
    const content = asString(delta["content"]);
    if (content !== "") {
      this.slot("text", { type: "text", text: "" }).text += content;
      this.emit({ type: "text", text: content });
    }
    const refusal = asString(delta["refusal"]);
    if (refusal !== "") {
      this.slot("refusal", { type: "refusal", reason: "" }).reason += refusal;
    }
    if (Array.isArray(delta["tool_calls"])) {
      for (const call of delta["tool_calls"]) this.toolCall(asObject(call));
    }
  }

  output(): PortOutput<"inference", "complete"> | undefined {
    if (!this.finished) return undefined;
    const [turn, usage, stopReason] = [
      this.turn(),
      this.usage(),
      this.stopReason(),
    ];
    return { turn, usage, stopReason };
  }

  private turn(): Turn {
    const content = [...this.slots.values()].map((slot): ContentBlock => {
      if (slot.type !== "tool_call") return slot;
      const { id, name, json } = slot;
      return { type: "tool_call", id, name, arguments: parseArguments(json) };
    });
    const { model } = this;
    return { role: "assistant", content, model, at: new Date().toISOString() };
  }

  // A refusal is a refusal whatever finish_reason the relay sent with it.
  private stopReason(): StopReason {
    return this.slots.has("refusal") ? "refusal" : this.finishReason;
  }

  // prompt_tokens includes the cached tokens, which the inference usage rules count
  // apart; completion_tokens already includes the reasoning tokens.
  private usage(): TokenUsage {
    const usage = this.wireUsage;
    const prompt = asObject(usage["prompt_tokens_details"]);
    const completion = asObject(usage["completion_tokens_details"]);
    const cached = count(prompt["cached_tokens"]);
    return {
      input: Math.max(count(usage["prompt_tokens"]) - cached, 0),
      output: count(usage["completion_tokens"]),
      cacheRead: cached,
      cacheWrite: 0,
      thinking: count(completion["reasoning_tokens"]),
    };
  }

  private slot<S extends Slot>(key: string, fresh: S): S {
    const existing = this.slots.get(key);
    if (existing !== undefined) return existing as S;
    this.slots.set(key, fresh);
    return fresh;
  }

  // OpenAI sends the id and name on a call's first delta and only argument
  // fragments after; some relays repeat the id or send null fields.
  private toolCall(delta: Json): void {
    const fn = asObject(delta["function"]);
    const call = this.slot(`call ${String(delta["index"] ?? 0)}`, {
      type: "tool_call",
      id: "",
      name: "",
      json: "",
      opened: false,
    });
    call.id ||= asString(delta["id"]);
    call.name ||= toolNames.decode(asString(fn["name"]));
    const fragment = asString(fn["arguments"]);
    call.json += fragment;
    if (call.opened) {
      if (fragment !== "") this.emitArguments(call, fragment);
    } else if (call.id !== "" && call.name !== "") {
      this.open(call);
    }
  }

  // The opening delta, then in one piece whatever arrived before the id and
  // name did: a relay may send a fragment ahead of the id.
  private open(call: CallSlot): void {
    call.opened = true;
    const { id, name, json } = call;
    this.emit({ type: "tool_call", id, name, argumentsJson: "" });
    if (json !== "") this.emitArguments(call, json);
  }

  private emitArguments(call: CallSlot, argumentsJson: string): void {
    const { id, name } = call;
    this.emit({ type: "tool_call", id, name, argumentsJson });
  }

  // A relay that never sends a call's id still has its call shown and
  // answerable: the turn and its deltas carry one id minted here, unique so
  // that two id-less calls stay two calls.
  private openRemaining(): void {
    for (const slot of this.slots.values()) {
      if (slot.type !== "tool_call" || slot.opened) continue;
      slot.id ||= `call_${crypto.randomUUID()}`;
      this.open(slot);
    }
  }
}
