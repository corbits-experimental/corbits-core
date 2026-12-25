import { createHash, type Hash } from "node:crypto";

// SHA-256 fed a piece at a time, so a blob is hashed as it streams:
// WebCrypto's digest takes its input whole.
export class Sha256 {
  private readonly hash: Hash = createHash("sha256");

  update(bytes: Uint8Array): this {
    this.hash.update(bytes);
    return this;
  }

  hex(): string {
    return this.hash.digest("hex");
  }
}
