import type { ToolAnswer } from "@corbits-experimental/core-adapter-kit";
import { bytes, type ResultContent } from "@corbits-experimental/core-protocol";

type Block = Exclude<ResultContent, string | Record<string, unknown>>[number];

// The content kinds of an MCP tool result (MCP's `ContentBlock`).
type McpContent =
  | { type: "text"; text: string }
  | { type: "image" | "audio"; data: string; mimeType: string }
  | {
      type: "resource";
      resource: {
        uri: string;
        mimeType?: string;
        text?: string;
        blob?: string;
      };
    }
  | { type: "resource_link"; uri: string; name: string; mimeType?: string };

export interface CallResult {
  content?: McpContent[];
  structuredContent?: unknown;
  isError?: boolean;
}

const OCTETS = "application/octet-stream";

// MCP carries media as base64; the run keeps it as bytes, which the
// executor puts into the run's blobs before the result is written.
const decoded = (data: string, mediaType: string) =>
  bytes(Uint8Array.fromBase64(data), mediaType);

// A text resource reads as its text; a binary one, or a link, is a document
// the model is handed by its bytes or by URL.
function blockOf(item: McpContent): Block {
  switch (item.type) {
    case "text":
      return { type: "text", text: item.text };
    case "image":
    case "audio": {
      const { type, data, mimeType } = item;
      return { type, source: { kind: "blob", ...decoded(data, mimeType) } };
    }
    case "resource": {
      const { uri: title, text, blob = "", mimeType = OCTETS } = item.resource;
      if (text !== undefined) return { type: "text", text };
      return {
        type: "document",
        title,
        source: { kind: "blob", ...decoded(blob, mimeType) },
      };
    }
    case "resource_link": {
      const { uri: url, name: title, mimeType = OCTETS } = item;
      return {
        type: "document",
        title,
        source: { kind: "url", mediaType: mimeType, url },
      };
    }
    default:
      return { type: "text", text: JSON.stringify(item) };
  }
}

// Text alone reads best as a string; media stays as blocks so it reaches the
// model as media. A result the server flagged `isError` is the tool's own
// failure, coded `tool-error`; structured content is for
// the application, in `detail`.
export function answerOf(result: CallResult): ToolAnswer {
  const blocks = (result.content ?? []).map((item) => blockOf(item));
  const texts = blocks.flatMap((b) => (b.type === "text" ? [b.text] : []));
  const content = texts.length === blocks.length ? texts.join("\n") : blocks;
  const { structuredContent: detail } = result;
  const answer = { content, ...(detail === undefined ? {} : { detail }) };
  if (result.isError !== true) return answer;
  const message = typeof content === "string" ? content : "the tool failed";
  return { ...answer, isError: true, error: { code: "tool-error", message } };
}
