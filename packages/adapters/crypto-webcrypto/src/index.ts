import { abortable, type Crypto } from "@corbits-experimental/core-protocol";

// Key strings: public keys are base64 of the raw 32-byte
// key, private keys base64 of PKCS#8, since WebCrypto exports neither curve's
// private key raw.

const { subtle } = globalThis.crypto;
const X25519 = { name: "X25519" };
const ED25519 = { name: "Ed25519" };
const KEY_BYTES = 32;
const IV_BYTES = 12;
const INFO = new TextEncoder().encode("intx-seal-v1");

type Bytes = Uint8Array<ArrayBuffer>;
type KeyPair = { publicKey: string; privateKey: string };

const toB64 = (bytes: Uint8Array): string => bytes.toBase64();
const fromB64 = (b64: string): Bytes => Uint8Array.fromBase64(b64);
const concat = (...parts: Uint8Array[]): Bytes => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};

async function generate(
  algorithm: { name: string },
  usages: ("deriveBits" | "sign" | "verify")[],
): Promise<KeyPair> {
  const keys = (await subtle.generateKey(
    algorithm,
    true,
    usages,
  )) as CryptoKeyPair;
  const pub = new Uint8Array(await subtle.exportKey("raw", keys.publicKey));
  const priv = new Uint8Array(await subtle.exportKey("pkcs8", keys.privateKey));
  return { publicKey: toB64(pub), privateKey: toB64(priv) };
}

// The ephemeral key salts HKDF so each envelope gets its own AES key; `aad`
// is bound by AES-GCM itself.
async function aesKey(
  own: CryptoKey,
  peerRaw: Bytes,
  epk: Bytes,
): Promise<CryptoKey> {
  const peer = await subtle.importKey("raw", peerRaw, X25519, false, []);
  const shared = await subtle.deriveBits(
    { name: "X25519", public: peer },
    own,
    256,
  );
  const hkdf = await subtle.importKey("raw", shared, "HKDF", false, [
    "deriveKey",
  ]);
  return subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: epk, info: INFO },
    hkdf,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

// Envelope: base64(ephemeralPublicKey || iv || ciphertext).
async function seal(
  recipientPublicKey: string,
  plaintext: Uint8Array,
  aad: string,
): Promise<string> {
  const ephemeral = (await subtle.generateKey(X25519, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const epk = new Uint8Array(
    await subtle.exportKey("raw", ephemeral.publicKey),
  );
  const key = await aesKey(
    ephemeral.privateKey,
    fromB64(recipientPublicKey),
    epk,
  );
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const additionalData = new TextEncoder().encode(aad);
  const sealed = await subtle.encrypt(
    { name: "AES-GCM", iv, additionalData },
    key,
    plaintext.slice(),
  );
  return toB64(concat(epk, iv, new Uint8Array(sealed)));
}

async function open(
  privateKey: string,
  envelope: string,
  aad: string,
): Promise<Uint8Array> {
  const bytes = fromB64(envelope);
  const epk = bytes.slice(0, KEY_BYTES);
  const iv = bytes.slice(KEY_BYTES, KEY_BYTES + IV_BYTES);
  const own = await subtle.importKey(
    "pkcs8",
    fromB64(privateKey),
    X25519,
    false,
    ["deriveBits"],
  );
  const key = await aesKey(own, epk, epk);
  const additionalData = new TextEncoder().encode(aad);
  const plain = await subtle.decrypt(
    { name: "AES-GCM", iv, additionalData },
    key,
    bytes.slice(KEY_BYTES + IV_BYTES),
  );
  return new Uint8Array(plain);
}

// Stateless, so every factory call can share the same operations.
const webcrypto: Crypto = {
  generateSigningKeyPair: (signal) =>
    abortable(signal, () => generate(ED25519, ["sign", "verify"])),

  generateSealingKeyPair: (signal) =>
    abortable(signal, () => generate(X25519, ["deriveBits"])),

  sign: ({ privateKey, content }, signal) =>
    abortable(signal, async () => {
      const key = await subtle.importKey(
        "pkcs8",
        fromB64(privateKey),
        ED25519,
        false,
        ["sign"],
      );
      return new Uint8Array(await subtle.sign(ED25519, key, content.slice()));
    }),

  verify: ({ publicKey, content, signature }, signal) =>
    abortable(signal, async () => {
      const key = await subtle.importKey(
        "raw",
        fromB64(publicKey),
        ED25519,
        false,
        ["verify"],
      );
      return subtle.verify(ED25519, key, signature.slice(), content.slice());
    }),

  seal: ({ recipientPublicKey, plaintext, aad }, signal) =>
    abortable(signal, () => seal(recipientPublicKey, plaintext, aad)),

  open: ({ privateKey, envelope, aad }, signal) =>
    abortable(signal, () => open(privateKey, envelope, aad)),
};

export function createCryptoWebcrypto(): Crypto {
  return { ...webcrypto };
}
