// The lowercase hex SHA-256 of `bytes`. WebCrypto, so it runs wherever the
// protocol does.
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    bytes as Uint8Array<ArrayBuffer>,
  );
  return new Uint8Array(digest).toHex();
}

// The lowercase hex SHA-256 of the UTF-8 envelope string.
export function envelopeHash(envelope: string): Promise<string> {
  return sha256Hex(new TextEncoder().encode(envelope));
}

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const MASK = 0xffffffffffffffffn;

// FNV-1a 64 over the UTF-8 bytes, 16 lowercase hex digits.
// Synchronous and trivial to port, because a node in any language must
// derive the same child signal id.
export function fnv1a64(text: string): string {
  let hash = FNV_OFFSET;
  for (const byte of new TextEncoder().encode(text)) {
    hash = ((hash ^ BigInt(byte)) * FNV_PRIME) & MASK;
  }
  return hash.toString(16).padStart(16, "0");
}
