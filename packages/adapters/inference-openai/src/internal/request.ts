// The Chat Completions body for one `inference.complete` input. Blocks the
// API cannot carry become text with a marker instead of failing the call.

import {
  blockMarker,
  toolNameCodec,
  type MediaData,
} from "@corbits-experimental/core-adapter-kit";
import type {
  ContentBlock,
  PortInput,
  Turn,
} from "@corbits-experimental/core-protocol";

// Chat Completions takes tool names of `^[a-zA-Z0-9_-]{1,64}$`.
export const toolNames = toolNameCodec(64);

type Json = Record<string, unknown>;
type Input = PortInput<"inference", "complete">;
type ToolResult = Extract<ContentBlock, { type: "tool_result" }>;

// gpt-5.6 Chat Completions rejects function tools unless reasoning_effort is
// "none"; reasoned tool use is on the Responses API.
const NO_REASONING_WITH_TOOLS = new Set(
  "gpt-5.6-sol gpt-5.6-terra gpt-5.6-luna".split(" "),
);

const asText = (block: ContentBlock): string =>
  block.type === "text" ? block.text : blockMarker(block);

// Images go as a data URL of their bytes or a public URL, documents as a
// PDF data URL or an OpenAI file id; anything else has no part shape here.
function toPart(block: ContentBlock, media: MediaData): Json | string {
  if (block.type !== "image" && block.type !== "document") return asText(block);
  const { source } = block;
  let url: string | undefined;
  if (source.kind === "blob") {
    url = `data:${source.mediaType};base64,${media.get(source.blob) ?? ""}`;
  }
  if (source.kind === "url") url = source.url;
  if (block.type === "image" && url !== undefined) {
    return { type: "image_url", image_url: { url } };
  }
  if (source.kind === "file-reference" && block.type === "document") {
    return { type: "file", file: { file_id: source.reference } };
  }
  if (source.kind === "blob" && source.mediaType === "application/pdf") {
    return { type: "file", file: { filename: "document.pdf", file_data: url } };
  }
  return asText(block);
}

const isMedia = (part: Json | string): part is Json => typeof part !== "string";

// The tool role has no error flag, so an error is marked inside the content.
// It takes only text, so media is named here and sent in the user message.
function toToolMessage(result: ToolResult, media: MediaData): Json {
  const text = result.content
    .map((block) => {
      const part = toPart(block, media);
      return isMedia(part) ? `[${block.type} attached below]` : part;
    })
    .join("\n");
  const content = result.isError === true ? `<error>\n${text}\n</error>` : text;
  return { role: "tool", tool_call_id: result.callId, content };
}

function toUser(blocks: ContentBlock[], media: MediaData): Json[] {
  const results = blocks.filter((b) => b.type === "tool_result");
  const messages = results.map((result) => toToolMessage(result, media));
  const attached = results
    .flatMap((result) => result.content)
    .map((block) => toPart(block, media))
    .filter((part) => isMedia(part));
  const parts = [
    ...attached,
    ...blocks.flatMap((b) =>
      b.type === "tool_result" ? [] : [toPart(b, media)],
    ),
  ];
  if (parts.length === 0) return messages;
  // Multimodal content must be typed parts; plain text collapses to a string.
  const content = parts.every((part) => typeof part === "string")
    ? parts.join("")
    : parts.map((part) =>
        typeof part === "string" ? { type: "text", text: part } : part,
      );
  return [...messages, { role: "user", content }];
}

const optional = (key: string, value: unknown): Json =>
  value === undefined ? {} : { [key]: value };
const fn = (name: string, rest: Json): Json => ({
  type: "function",
  function: { name: toolNames.encode(name), ...rest },
});

function toAssistant(blocks: ContentBlock[]): Json[] {
  const calls: Json[] = [];
  const thinking: string[] = [];
  let text = "";
  for (const b of blocks) {
    if (b.type === "tool_call") {
      const args = JSON.stringify(b.arguments);
      calls.push({ id: b.id, ...fn(b.name, { arguments: args }) });
    } else if (b.type === "thinking") thinking.push(b.thinking);
    else text += asText(b);
  }
  if (text === "" && calls.length === 0 && thinking.length === 0) return [];
  const message: Json = { role: "assistant", content: text || null };
  if (thinking.length > 0) message["reasoning_content"] = thinking.join("");
  if (calls.length > 0) message["tool_calls"] = calls;
  return [message];
}

const hasResult = (turn: Turn | undefined): turn is Turn =>
  turn?.content.some((b) => b.type === "tool_result") === true;

// Each result of a parallel call is its own turn, and the API refuses a user
// message between their tool messages, so adjacent results become one turn.
function joinResults(turns: readonly Turn[]): Turn[] {
  const joined: Turn[] = [];
  for (const turn of turns) {
    const last = joined.at(-1);
    if (hasResult(last) && hasResult(turn)) {
      const content = [...last.content, ...turn.content];
      joined[joined.length - 1] = { ...last, content };
    } else joined.push(turn);
  }
  return joined;
}

function toMessages(turn: Turn, media: MediaData): Json[] {
  if (turn.role === "user") return toUser(turn.content, media);
  if (turn.role === "assistant") return toAssistant(turn.content);
  const content = turn.content.map((b) => asText(b)).join("\n\n");
  return [{ role: "system", content }];
}

export function buildBody(input: Input, model: string, media: MediaData): Json {
  const options = input.options ?? {};
  const { systemPrompt } = options;
  // "max" is per model; "high" is the highest every reasoning model takes.
  let effort: string | undefined =
    options.effort === "max" ? "high" : options.effort;
  if (input.tools.length > 0 && NO_REASONING_WITH_TOOLS.has(model)) {
    effort = "none";
  }
  const tools = input.tools.map((tool) =>
    fn(tool.name, {
      description: tool.description,
      parameters: tool.inputSchema,
    }),
  );
  return {
    model,
    messages: [
      ...(systemPrompt === undefined
        ? []
        : [{ role: "system", content: systemPrompt }]),
      ...joinResults(input.turns).flatMap((turn) => toMessages(turn, media)),
    ],
    stream: true,
    // Without it the stream carries no usage at all.
    stream_options: { include_usage: true },
    ...optional("max_completion_tokens", options.maxTokens),
    ...optional("temperature", options.temperature),
    ...optional("reasoning_effort", effort),
    ...optional("tools", tools.length > 0 ? tools : undefined),
  };
}
