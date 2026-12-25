import type { InferenceDelta } from "@corbits-experimental/core-adapter-kit";
import type { Part, Reply } from "./types.ts";

/** What comes piece by piece, for as many as read it. */
export class Queue<T> implements AsyncIterable<T> {
  private readonly items: T[] = [];
  private wake = Promise.withResolvers<void>();
  private isOver = false;

  push(item: T): void {
    this.items.push(item);
    this.rouse();
  }

  end(): void {
    this.isOver = true;
    this.rouse();
  }

  private rouse(): void {
    const { resolve } = this.wake;
    this.wake = Promise.withResolvers<void>();
    resolve();
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    let at = 0;
    const next = async (): Promise<IteratorResult<T>> => {
      const item = this.items[at];
      if (at < this.items.length) {
        at += 1;
        return { done: false, value: item as T };
      }
      if (this.isOver) return { done: true, value: undefined };
      await this.wake.promise;
      return next();
    };
    return { next };
  }
}

/** What a reader is told of a piece of the model's answer. */
export function partOf(d: InferenceDelta): Part | undefined {
  if (d.type === "text") return { type: "text", text: d.text };
  if (d.type === "thinking") return { type: "thinking", text: d.thinking };
  return d.type === "tool_call" && d.argumentsJson === ""
    ? { type: "tool", tool: d.name }
    : undefined;
}

// The text of a field in JSON that has not all come: up to where it breaks off, never inside an escape.
function fieldIn(json: string, field: string): string {
  const found = new RegExp(
    String.raw`"${RegExp.escape(field)}"\s*:\s*"(?<text>(?:[^"\\]|\\u[\da-f]{4}|\\[^u])*)`,
    "isu",
  ).exec(json);
  return JSON.parse(`"${found?.groups?.["text"] ?? ""}"`) as string;
}

async function* textOf(parts: AsyncIterable<Part>): AsyncGenerator<string> {
  for await (const p of parts) if (p.type === "text") yield p.text;
}

async function* fieldOf(
  parts: AsyncIterable<Part>,
  field: string,
): AsyncGenerator<string> {
  let json = "";
  let shown = 0;
  for await (const p of parts) {
    // After a call of a tool the model begins its answer anew.
    if (p.type === "tool") [json, shown] = ["", 0];
    if (p.type !== "text") continue;
    json += p.text;
    const text = fieldIn(json, field);
    if (text.length > shown) yield text.slice(shown);
    shown = text.length;
  }
}

/** A reply of what comes and what it comes to: thrown to whoever awaits it or reads its parts. */
export function replyOf<Out>(
  parts: AsyncIterable<Part>,
  done: Promise<Out>,
): Reply<Out> {
  async function* all(): AsyncGenerator<Part> {
    yield* parts;
    await done;
  }
  return Object.assign(done, {
    [Symbol.asyncIterator]: all,
    text: (field?: string) =>
      field === undefined ? textOf(all()) : fieldOf(all(), field),
  }) as unknown as Reply<Out>;
}
