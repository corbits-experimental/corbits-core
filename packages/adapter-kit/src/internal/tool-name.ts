// Invertible tool-name codec for providers whose wire takes only
// `^[A-Za-z0-9_-]{1,maxLength}$`, though tool names may be package-qualified
// (`@scope/pkg:tool`). A name already valid passes through; any other is
// prefixed with MARKER and each byte of every other character (`-`, the
// escape sentinel, included) becomes `-XX`. decode(encode(x)) is x, and a
// name decode cannot invert comes back unchanged, so a hallucinated name
// reaches the tools port as an unknown tool instead of failing the call.

import { failure } from "@corbits-experimental/core-protocol";
import { Fault } from "./fault.ts";

const MARKER = "IX_";

export interface ToolNameCodec {
  // Throws a Fault (`invalid-request`) for a name too long on the wire.
  encode(name: string): string;
  decode(wire: string): string;
}

const hex = (byte: number): string =>
  `-${byte.toString(16).toUpperCase().padStart(2, "0")}`;

const escape = (ch: string): string =>
  [...new TextEncoder().encode(ch)].map((byte) => hex(byte)).join("");

export function toolNameCodec(maxLength: number): ToolNameCodec {
  return {
    encode(name) {
      const safe = /^[A-Za-z_][\w-]*$/u.test(name) && !name.startsWith(MARKER);
      const wire = safe ? name : MARKER + name.replaceAll(/\W/gu, escape);
      if (wire.length > maxLength) {
        const message = `tool name "${name}" is ${String(wire.length)} characters on the wire, over the limit of ${String(maxLength)}`;
        throw new Fault(
          failure({ message, code: "invalid-request", retryable: false }),
        );
      }
      return wire;
    },
    decode(wire) {
      const body = wire.slice(MARKER.length);
      if (!wire.startsWith(MARKER) || !/^(?:\w|-[\da-f]{2})*$/iu.test(body)) {
        return wire;
      }
      try {
        return decodeURIComponent(body.replaceAll("-", "%"));
      } catch {
        return wire;
      }
    },
  };
}
