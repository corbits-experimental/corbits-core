// The Messages API body for one `inference.complete` input. Blocks the API
// cannot carry become text with a marker instead of failing the call.

import {
  blockMarker,
  Fault,
  toolNameCodec,
  type MediaData,
} from "@corbits-experimental/core-adapter-kit";
import {
  failure,
  type ContentBlock,
  type PortInput,
  type Turn,
} from "@corbits-experimental/core-protocol";

// The Messages API takes tool names of `^[a-zA-Z0-9_-]{1,128}$`.
export const toolNames = toolNameCodec(128);

type Json = Record<string, unknown>;
type Input = PortInput<"inference", "complete">;
type Options = NonNullable<Input["options"]>;
type Media = Extract<ContentBlock, { type: "image" }>["source"];

// Models that reject thinking {type: "enabled", budget_tokens} and take
// {type: "adaptive"} with output_config.effort instead.
const ADAPTIVE = new Set(
  "claude-opus-5-5 claude-sonnet-5-5 claude-haiku-5-5 claude-fable-5-1 claude-sonnet-5 claude-opus-5 claude-fable-5 claude-opus-4-8 claude-opus-4-6 claude-opus-4-7 claude-sonnet-4-6".split(
    " ",
  ),
);
// Adaptive models whose API default effort is "medium" rather than "high":
// thinking on with no effort sends none, so that default applies.
const MEDIUM_DEFAULT = new Set(["claude-opus-5-5", "claude-haiku-5-5"]);
// The thinking budget an effort maps to on a model that takes a budget.
const BUDGET = { low: 1024, medium: 8192, high: 24576, max: 24576 } as const;
const EPHEMERAL = { type: "ephemeral" };

// Effort and thinking.budgetTokens are two spellings of one intent, so an
// effort alone turns thinking on; thinking.enabled: false wins over it on a
// classic model, where effort has no other field.
function reasoning(model: string, options: Options, maxTokens: number): Json {
  const { effort, thinking } = options;
  const on = thinking?.enabled ?? effort !== undefined;
  if (ADAPTIVE.has(model)) {
    const level =
      effort ?? (on && !MEDIUM_DEFAULT.has(model) ? "high" : undefined);
    return {
      ...(on ? { thinking: { type: "adaptive" } } : {}),
      ...(level === undefined ? {} : { output_config: { effort: level } }),
    };
  }
  if (!on) return {};
  const budget =
    thinking?.budgetTokens ?? (effort === undefined ? 1024 : BUDGET[effort]);
  // The cap bounds thinking and answer together and is the caller's, so the
  // call fails with the fix rather than the provider rejecting it.
  if (effort !== undefined && maxTokens <= budget) {
    const message = `effort "${effort}" on ${model} needs a thinking budget of ${String(budget)} tokens; set maxTokens above it`;
    throw new Fault(
      failure({ message, code: "invalid-request", retryable: false }),
    );
  }
  return { thinking: { type: "enabled", budget_tokens: budget } };
}

// File references and URLs carry no media type: Anthropic knows a file by id
// and infers a URL's type from what it fetches. A blob's bytes go inline.
function toSource(source: Media, media: MediaData): Json {
  if (source.kind === "file-reference") {
    return { type: "file", file_id: source.reference };
  }
  if (source.kind === "url") return { type: "url", url: source.url };
  const data = media.get(source.blob) ?? "";
  return { type: "base64", media_type: source.mediaType, data };
}

const optional = (key: string, value: unknown): Json =>
  value === undefined ? {} : { [key]: value };

function toBlock(block: ContentBlock, media: MediaData): Json {
  switch (block.type) {
    case "text":
      return { type: "text", text: block.text };
    case "thinking":
      // The signature must echo back verbatim or the API rejects the turn.
      return { ...block };
    case "redacted_thinking":
      return { type: "redacted_thinking", data: block.data };
    case "image":
      return { type: "image", source: toSource(block.source, media) };
    case "document":
      return {
        type: "document",
        source: toSource(block.source, media),
        ...optional("title", block.title),
        ...optional("context", block.context),
      };
    case "tool_call":
      return {
        type: "tool_use",
        id: block.id,
        name: toolNames.encode(block.name),
        input: block.arguments,
      };
    case "tool_result":
      return {
        type: "tool_result",
        tool_use_id: block.callId,
        // tool_result content takes only text and images.
        content: block.content.map((part) =>
          part.type === "text" || part.type === "image"
            ? toBlock(part, media)
            : { type: "text", text: blockMarker(part) },
        ),
        ...(block.isError === true ? { is_error: true } : {}),
      };
    default:
      return { type: "text", text: blockMarker(block) };
  }
}

// A breakpoint on the newest user turn caches every turn before it for the
// next request.
function toMessage(turn: Turn, cache: boolean, media: MediaData): Json {
  const content = turn.content.map((block) => toBlock(block, media));
  const last = content.at(-1);
  if (cache && last !== undefined) last["cache_control"] = EPHEMERAL;
  return { role: turn.role === "assistant" ? "assistant" : "user", content };
}

export function buildBody(input: Input, model: string, media: MediaData): Json {
  const options = input.options ?? {};
  const turns = input.turns.filter((turn) => turn.role !== "system");
  const system =
    options.systemPrompt ??
    input.turns
      .filter((turn) => turn.role === "system")
      .flatMap((turn) => turn.content)
      .map((block) => (block.type === "text" ? block.text : blockMarker(block)))
      .join("\n\n");
  const lastUser = turns.findLastIndex((turn) => turn.role !== "assistant");
  const maxTokens = options.maxTokens ?? 4096;
  const tools: Json[] = input.tools.map((tool) => ({
    name: toolNames.encode(tool.name),
    description: tool.description,
    input_schema: tool.inputSchema,
  }));
  const lastTool = tools.at(-1);
  if (lastTool !== undefined) lastTool["cache_control"] = EPHEMERAL;
  return {
    model,
    max_tokens: maxTokens,
    messages: turns.map((turn, i) => toMessage(turn, i === lastUser, media)),
    stream: true,
    ...(system === ""
      ? {}
      : { system: [{ type: "text", text: system, cache_control: EPHEMERAL }] }),
    ...reasoning(model, options, maxTokens),
    ...(tools.length > 0 ? { tools } : {}),
    ...optional("temperature", options.temperature),
  };
}
