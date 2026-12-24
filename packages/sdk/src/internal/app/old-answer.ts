import type { ContentBlock } from "@corbits-experimental/core-protocol";

// What was an answer of its own to the older `defineTool`, and is read as data by `tool`.

const MEDIA = new Set(["image", "audio", "video", "document"]);
const isBlock = (one: unknown): one is ContentBlock => {
  const { type, text, source } = (one ?? {}) as Record<string, unknown>;
  return type === "text"
    ? typeof text === "string"
    : MEDIA.has(type as string) && typeof source === "object";
};
export const isBlocks = (v: unknown): boolean =>
  Array.isArray(v) && v.length > 0 && v.every((one) => isBlock(one));

const KEYS = new Set(["content", "detail", "isError", "error", "pending"]);

/** The new way to say what an answer of an old shape said; undefined for any other. */
export function newWayFor(gave: unknown): string | undefined {
  if (isBlocks(gave)) {
    return "a list of content blocks: return content([..]) for the model to see them";
  }
  if (typeof gave !== "object" || gave === null || Array.isArray(gave)) {
    return undefined;
  }
  const keys = Object.keys(gave);
  if (keys.length === 0 || !keys.every((key) => KEYS.has(key))) {
    return undefined;
  }
  if ("error" in gave || "isError" in gave) {
    return `{ ${keys.join(", ")} }: throw new Failed({ code, message }) for the call to fail`;
  }
  if ("pending" in gave) {
    return "{ pending }: return pending(..) for somebody to answer it later";
  }
  return "content" in gave
    ? `{ ${keys.join(", ")} }: return the content itself, or content([..]) for blocks`
    : undefined;
}
