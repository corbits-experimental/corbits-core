// Key strings: a public key is base64 of the raw key (32 bytes for both
// curves), a private key base64 of its PKCS#8 encoding. Signing and sealing
// use different curves, so they have separate key pairs.
export interface KeyPair {
  publicKey: string;
  privateKey: string;
}

export interface SignRequest {
  privateKey: string;
  content: Uint8Array;
}

export interface VerifyRequest {
  publicKey: string;
  content: Uint8Array;
  signature: Uint8Array;
}

// The envelope format is set by the crypto port's rules. `aad` binds the envelope to its
// context so it cannot be replayed elsewhere.
export interface SealRequest {
  recipientPublicKey: string;
  plaintext: Uint8Array;
  aad: string;
}

export interface OpenRequest {
  privateKey: string;
  envelope: string;
  aad: string;
}

export interface Crypto {
  // Ed25519.
  generateSigningKeyPair(signal?: AbortSignal): Promise<KeyPair>;
  // X25519.
  generateSealingKeyPair(signal?: AbortSignal): Promise<KeyPair>;
  sign(req: SignRequest, signal?: AbortSignal): Promise<Uint8Array>;
  verify(req: VerifyRequest, signal?: AbortSignal): Promise<boolean>;
  seal(req: SealRequest, signal?: AbortSignal): Promise<string>;
  open(req: OpenRequest, signal?: AbortSignal): Promise<Uint8Array>;
}
