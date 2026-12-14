// The envelope format of the crypto port on WebCrypto, so the secrets and
// isolation cases can open what an adapter sealed and seal what a sidecar
// must open, without a Crypto adapter; and the same recipe as a Crypto, for an
// adapter's own tests.

import type { Crypto } from "../../internal/ports/crypto.ts";

const { subtle } = crypto;
const X25519 = { name: "X25519" };
const KEY_BYTES = 32;
const IV_BYTES = 12;
const INFO = new TextEncoder().encode("intx-seal-v1");

type Bytes = Uint8Array<ArrayBuffer>;

async function aesKey(own: CryptoKey, peer: Bytes, salt: Bytes) {
  const publicKey = await subtle.importKey("raw", peer, X25519, false, []);
  const shared = await subtle.deriveBits(
    { name: "X25519", public: publicKey },
    own,
    256,
  );
  const hkdf = await subtle.importKey("raw", shared, "HKDF", false, [
    "deriveKey",
  ]);
  return subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt, info: INFO },
    hkdf,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

// A recipient key pair: the public key as the protocol writes it, the
// private one kept as a key object.
export async function sealingPair(): Promise<{
  publicKey: string;
  privateKey: CryptoKey;
}> {
  const keys = (await subtle.generateKey(X25519, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const raw = new Uint8Array(await subtle.exportKey("raw", keys.publicKey));
  return { publicKey: raw.toBase64(), privateKey: keys.privateKey };
}

export async function seal(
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
  const recipient = Uint8Array.fromBase64(recipientPublicKey);
  const key = await aesKey(ephemeral.privateKey, recipient, epk);
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const additionalData = new TextEncoder().encode(aad);
  const sealed = new Uint8Array(
    await subtle.encrypt(
      { name: "AES-GCM", iv, additionalData },
      key,
      plaintext.slice(),
    ),
  );
  return new Uint8Array([...epk, ...iv, ...sealed]).toBase64();
}

export async function open(
  privateKey: CryptoKey,
  envelope: string,
  aad: string,
): Promise<Uint8Array> {
  const all = Uint8Array.fromBase64(envelope);
  const epk = all.slice(0, KEY_BYTES);
  const key = await aesKey(privateKey, epk, epk);
  const plain = await subtle.decrypt(
    {
      name: "AES-GCM",
      iv: all.slice(KEY_BYTES, KEY_BYTES + IV_BYTES),
      additionalData: new TextEncoder().encode(aad),
    },
    key,
    all.slice(KEY_BYTES + IV_BYTES),
  );
  return new Uint8Array(plain);
}

type SealingOp = "generateSealingKeyPair" | "seal" | "open";

const unused = (): Promise<never> =>
  Promise.reject(new Error("not an op this test lets the adapter call"));

// The sealing recipe as a Crypto, with keys as the port writes them (raw
// public, PKCS#8 private, in base64), so a test checks an adapter's envelopes
// against the spec rather than against another adapter. Signing is not part
// of the recipe; it rejects, as does any op left out of `ops`, so a test can
// hold an adapter to the ops it may call.
export function specCrypto(
  ops: readonly SealingOp[] = ["generateSealingKeyPair", "seal", "open"],
): Crypto {
  const recipe: Pick<Crypto, SealingOp> = {
    async generateSealingKeyPair() {
      const pair = await sealingPair();
      const pkcs8 = await subtle.exportKey("pkcs8", pair.privateKey);
      const privateKey = new Uint8Array(pkcs8).toBase64();
      return { publicKey: pair.publicKey, privateKey };
    },
    seal: ({ recipientPublicKey, plaintext, aad }) =>
      seal(recipientPublicKey, plaintext, aad),
    async open({ privateKey, envelope, aad }) {
      const pkcs8 = Uint8Array.fromBase64(privateKey);
      const key = await subtle.importKey("pkcs8", pkcs8, X25519, false, [
        "deriveBits",
      ]);
      return open(key, envelope, aad);
    },
  };
  const allowed = <K extends SealingOp>(op: K): Crypto[K] =>
    (ops.includes(op) ? recipe[op] : unused) as Crypto[K];
  return {
    generateSigningKeyPair: unused,
    sign: unused,
    verify: unused,
    generateSealingKeyPair: allowed("generateSealingKeyPair"),
    seal: allowed("seal"),
    open: allowed("open"),
  };
}
