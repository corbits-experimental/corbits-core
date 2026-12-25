import { blobName } from "@corbits-experimental/core-protocol";

// `Director.hash` is a plain string made when a director is defined, so this
// is synchronous: WebCrypto's digest answers only a promise.
const PREFIX = "sha256-";
const encoder = new TextEncoder();

// The lowercase hex SHA-256 of `input`, a string read as its UTF-8 bytes.
export function sha256Hex(input: string | Uint8Array): string {
  const bytes = typeof input === "string" ? encoder.encode(input) : input;
  return blobName(bytes).slice(PREFIX.length);
}
