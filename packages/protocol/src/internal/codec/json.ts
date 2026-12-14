import { MAX_DEPTH } from "../events/schema.ts";
import { addEntry, CodecError, modelNumber, type Codec } from "./codec.ts";

// `application/json`, which every node speaks. Decoding is
// its own reader rather than JSON.parse, which keeps the last of two equal
// keys, reads a lone surrogate escape into a string no UTF-8 codec can
// carry, and has no depth bound.

const encoder = new TextEncoder();
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const NUMBER = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/uy;
// Where a string's plain run from `from` stops: its closing quote, an
// escape, or a control character, which JSON refuses raw; -1 past the end.
function stopOf(text: string, from: number): number {
  for (let i = from; i < text.length; i += 1) {
    const code = text.codePointAt(i) ?? 0;
    if (code === 0x22 || code === 0x5c || code < 0x20) return i;
  }
  return -1;
}
const ESCAPES: Readonly<Record<string, string>> = {
  '"': '"',
  "\\": "\\",
  "/": "/",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
};
const HEX4 = /^[0-9a-fA-F]{4}$/u;

const malformed = (at: number, what: string): CodecError =>
  new CodecError("malformed", `not JSON at character ${String(at)}: ${what}`);

class Reader {
  at = 0;
  constructor(private readonly text: string) {}

  space(): void {
    for (;;) {
      const code = this.text.codePointAt(this.at);
      if (code !== 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) {
        return;
      }
      this.at += 1;
    }
  }

  value(depth: number): unknown {
    this.space();
    const char = this.text[this.at];
    if (char === "{" || char === "[") {
      if (depth >= MAX_DEPTH) {
        throw new CodecError(
          "too-deep",
          `the value nests deeper than ${String(MAX_DEPTH)} arrays and objects`,
        );
      }
      return char === "{" ? this.object(depth + 1) : this.array(depth + 1);
    }
    if (char === '"') return this.string();
    for (const [word, value] of [
      ["true", true],
      ["false", false],
      ["null", null],
    ] as const) {
      if (this.text.startsWith(word, this.at)) {
        this.at += word.length;
        return value;
      }
    }
    return this.number();
  }

  number(): number {
    NUMBER.lastIndex = this.at;
    const match = NUMBER.exec(this.text);
    if (match === null) throw malformed(this.at, "no value");
    this.at += match[0].length;
    return modelNumber(Number(match[0]));
  }

  expect(char: string): void {
    this.space();
    if (this.text[this.at] !== char) throw malformed(this.at, `no ${char}`);
    this.at += 1;
  }

  // Whether the next character closes the container, taken if so.
  closes(char: string): boolean {
    this.space();
    if (this.text[this.at] !== char) return false;
    this.at += 1;
    return true;
  }

  array(depth: number): unknown[] {
    this.at += 1;
    const items: unknown[] = [];
    if (this.closes("]")) return items;
    for (;;) {
      items.push(this.value(depth));
      if (this.closes("]")) return items;
      this.expect(",");
    }
  }

  object(depth: number): Record<string, unknown> {
    this.at += 1;
    const entries = new Map<string, unknown>();
    if (this.closes("}")) return Object.fromEntries(entries);
    for (;;) {
      this.space();
      if (this.text[this.at] !== '"') throw malformed(this.at, "no key");
      const key = this.string();
      this.expect(":");
      addEntry(entries, key, this.value(depth));
      if (this.closes("}")) return Object.fromEntries(entries);
      this.expect(",");
    }
  }

  string(): string {
    this.at += 1;
    let out = "";
    for (;;) {
      const stop = stopOf(this.text, this.at);
      if (stop === -1) throw malformed(this.at, "an unterminated string");
      out += this.text.slice(this.at, stop);
      this.at = stop + 1;
      const char = this.text[stop];
      if (char === '"') break;
      if (char !== "\\") throw malformed(stop, "a control character");
      out += this.escape();
    }
    if (!out.isWellFormed()) {
      throw new CodecError(
        "not-in-model",
        "a string holds a lone surrogate, which is no Unicode scalar value",
      );
    }
    return out;
  }

  escape(): string {
    const char = this.text[this.at] ?? "";
    this.at += 1;
    const plain = ESCAPES[char];
    if (plain !== undefined) return plain;
    const hex = this.text.slice(this.at, this.at + 4);
    if (char !== "u" || !HEX4.test(hex)) {
      throw malformed(this.at - 1, "an escape JSON has not");
    }
    this.at += 4;
    // A code unit, which a surrogate pair's two escapes join into one code
    // point once the string is read.
    return String.fromCodePoint(Number.parseInt(hex, 16));
  }
}

export const jsonCodec: Codec = {
  mediaType: "application/json",
  encode: (value) => encoder.encode(JSON.stringify(value)),
  decode: (bytes) => {
    let text: string;
    try {
      text = utf8.decode(bytes);
    } catch {
      throw new CodecError("malformed", "the bytes are not UTF-8");
    }
    const reader = new Reader(text);
    const value = reader.value(0);
    reader.space();
    if (reader.at !== text.length) throw malformed(reader.at, "more after it");
    return value;
  },
};
