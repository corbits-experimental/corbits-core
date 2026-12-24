import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { sha256Hex } from "../internal/definition/sha256.ts";

test("the FIPS 180-4 test vectors", () => {
  expect(sha256Hex("")).toBe(
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  );
  expect(sha256Hex("abc")).toBe(
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
  expect(
    sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
  ).toBe("248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
  expect(sha256Hex("a".repeat(1_000_000))).toBe(
    "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0",
  );
});

test("a string is hashed as its UTF-8 bytes", () => {
  const text = "naïve 🦀";
  expect(sha256Hex(text)).toBe(sha256Hex(new TextEncoder().encode(text)));
});

test("every length across the block and padding boundaries", () => {
  const bytes = Uint8Array.from({ length: 200 }, (_, i) => (i * 31 + 7) % 256);
  for (let n = 0; n <= bytes.length; n++) {
    const part = bytes.subarray(0, n);
    expect(sha256Hex(part)).toBe(
      createHash("sha256").update(part).digest("hex"),
    );
  }
});
